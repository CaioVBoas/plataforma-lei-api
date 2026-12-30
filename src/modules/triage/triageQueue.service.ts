import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EtapaSubmissao, Prisma, TriageJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { Notices } from '../notices/notices.service';
import { lockOrganization } from '../projects/projects.locks';
import { AiService } from '../ai/ai.service';
import { DEPARTED_PARTNER, eraseTriageRunTexts } from './triageErasure';
import { publishAsWritten, writeTriage } from './triageOutcome';
import { TriageService } from './triage.service';
import { TriageResult } from './triage.types';

const TICK_MS = 15_000;
/**
 * Enquanto um processo cuida de uma demanda, renova a reserva. Se ele morrer,
 * outro a pega quando a reserva vence.
 */
const LEASE_MS = 2 * 60_000;
const RENEW_MS = 30_000;
const FIRST_WAIT_MS = 60_000;
const MAX_WAIT_MS = 60 * 60_000;
export const MAX_INVALID_OUTPUTS = 3;
const INVALID_OUTPUT_WAIT_MS = 10 * 60_000;

const UNUSABLE_ANSWERS = ['SAIDA_INVALIDA', 'BLOQUEADO'];
/** Só nestes ambientes, sem IA, a demanda sai sem triagem. Ausente ou outro valor espera. */
const APP_ENVS_WITHOUT_AI = ['development', 'test'];

type Failure = Extract<TriageResult, { ok: false }>;

/** Tria em segundo plano, uma demanda por vez, o que está em `triage_jobs`. */
@Injectable()
export class TriageQueue implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TriageQueue.name);
  private readonly publishesWithoutAi: boolean;
  private timer?: NodeJS.Timeout;
  private running = false;
  private reportedMissingAi = false;
  /** A cota é da chave, não da demanda: esgotada, as outras também esperam. */
  private quotaResetAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly triage: TriageService,
    private readonly ai: AiService,
    private readonly notices: Notices,
    config: ConfigService,
  ) {
    const appEnv = config.get<string>('APP_ENV');
    this.publishesWithoutAi =
      appEnv !== undefined && APP_ENVS_WITHOUT_AI.includes(appEnv);
  }

  /** Espera a limpeza da subida: sem isso, o desligamento pode fechar o banco no meio dela. */
  async onModuleInit() {
    this.timer = setInterval(() => this.wake(), TICK_MS);
    this.timer.unref();
    await this.eraseDepartedPartnersRuns();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /**
   * Ao subir: uma análise que a API perdeu no meio pode ter gravado texto de
   * organização que já saiu. Não impede a API de subir; registra só o tipo do erro.
   */
  async eraseDepartedPartnersRuns(): Promise<void> {
    try {
      await this.prisma.$transaction((tx) =>
        eraseTriageRunTexts(tx, { demand: { partner: DEPARTED_PARTNER } }),
      );
    } catch (error) {
      this.logger.error(
        `Não foi possível apagar textos da triagem de organizações que saíram (${errorName(error)}).`,
      );
    }
  }

  /** Na transação do envio, com a linha da demanda travada. */
  async enqueue(tx: Prisma.TransactionClient, demandId: number): Promise<void> {
    await tx.triageJob.deleteMany({ where: { demandId } });
    await tx.triageJob.create({ data: { demandId } });
  }

  /** Depois da transação do envio, para não esperar o próximo passo. */
  wake(): void {
    void this.runPending();
  }

  /** `clock` existe para o teste andar no tempo. */
  async runPending(clock = () => new Date()): Promise<void> {
    if (this.running || this.isWaitingForAi()) return;
    this.running = true;
    try {
      while (clock().getTime() >= this.quotaResetAt) {
        const job = await this.claim(clock());
        if (!job) return;
        await this.process(job, clock);
      }
    } catch (error) {
      this.logger.error(`Falha na fila da triagem: ${errorName(error)}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Sem provedor, as demandas esperam em análise, salvo em development e test.
   * A fila nem as toca: configurada a IA, a API reinicia e todas andam na hora.
   */
  private isWaitingForAi(): boolean {
    if (this.ai.isAvailable || this.publishesWithoutAi) return false;
    if (!this.reportedMissingAi) {
      this.reportedMissingAi = true;
      this.logger.error(
        'IA não configurada (AI_PROVIDER) e APP_ENV não é development nem test: nenhuma demanda enviada sai da análise até a API reiniciar com a IA.',
      );
    }
    return true;
  }

  /** `SKIP LOCKED`: dois processos nunca reservam a mesma linha. */
  private async claim(now: Date): Promise<TriageJob | undefined> {
    const lease = new Date(now.getTime() + LEASE_MS);
    const [job] = await this.prisma.$queryRaw<TriageJob[]>`
      UPDATE triage_jobs SET "nextAttemptAt" = ${lease}
      WHERE id = (
        SELECT id FROM triage_jobs
        WHERE "flaggedAt" IS NULL AND "nextAttemptAt" <= ${now}
        ORDER BY "nextAttemptAt", id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *`;
    return job;
  }

  private async process(job: TriageJob, clock: () => Date): Promise<void> {
    const renewal = setInterval(() => void this.renew(job, clock()), RENEW_MS);
    renewal.unref();
    try {
      const failure = await this.decide(job);
      if (failure) await this.postpone(job, failure, clock());
    } catch (error) {
      // Só o tipo: a mensagem do Prisma pode citar o texto da demanda
      this.logger.error(
        `Demanda ${job.demandId}: a triagem parou no meio (${errorName(error)}).`,
      );
      await this.postpone(job, null, clock());
    } finally {
      clearInterval(renewal);
      await this.eraseIfPartnerLeft(job.demandId);
    }
  }

  /**
   * A conta pode ser excluída durante a análise, depois de apagados os textos:
   * o que a chamada em andamento gravou sai aqui.
   */
  private async eraseIfPartnerLeft(demandId: number): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Espera uma exclusão que ainda não confirmou
      await lockOrganization(tx, demandId);
      const departed = await tx.demand.count({
        where: { id: demandId, partner: { accountDeletedAt: { not: null } } },
      });
      if (departed) await eraseTriageRunTexts(tx, { demandId });
    });
  }

  private async renew(job: TriageJob, now: Date): Promise<void> {
    await this.prisma.triageJob
      .updateMany({
        where: { id: job.id },
        data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `Demanda ${job.demandId}: reserva não renovada (${errorName(error)}).`,
        ),
      );
  }

  /** Devolve a falha, se a demanda continuar esperando. */
  private async decide(job: TriageJob): Promise<Failure | undefined> {
    const demand = await this.prisma.demand.findUnique({
      where: { id: job.demandId },
      include: { triageAnswers: { orderBy: { id: 'asc' } } },
    });
    if (demand?.stage !== EtapaSubmissao.EM_TRIAGEM) {
      await this.prisma.triageJob.deleteMany({ where: { id: job.id } });
      return;
    }

    if (!this.ai.isAvailable && this.publishesWithoutAi) {
      this.logger.warn(
        `Demanda ${demand.id} publicada sem triagem: AI_PROVIDER não configurado.`,
      );
      await this.finish(job, (tx) =>
        publishAsWritten(tx, this.notices, demand.id),
      );
      return;
    }

    const result = await this.triage.triage(
      {
        demandId: demand.id,
        answers: {
          today: demand.description,
          affected: demand.affectedAudience,
          wouldHelp: demand.expectedOutcome ?? '',
          canOffer: demand.offers.join('\n'),
        },
        clarifications: demand.triageAnswers.map(({ question, answer }) => ({
          question,
          answer,
        })),
        round: demand.triageAnswers.length,
      },
      () => this.isStillWaiting(job),
    );
    if (!result.ok) {
      if (result.reason !== 'CANCELADA') return result;
      await this.prisma.triageJob.deleteMany({ where: { id: job.id } });
      this.logger.log(
        `Demanda ${demand.id}: análise interrompida, o envio saiu da análise.`,
      );
      return;
    }

    await this.finish(job, (tx) =>
      writeTriage(
        tx,
        this.notices,
        demand.id,
        demand.triageAnswers,
        result.triage,
      ),
    );
  }

  /** Cada envio tem o próprio job: retirado ou reenviado, este some. */
  private async isStillWaiting(job: TriageJob): Promise<boolean> {
    const waiting = await this.prisma.triageJob.count({
      where: { id: job.id, demand: { stage: EtapaSubmissao.EM_TRIAGEM } },
    });
    return waiting > 0;
  }

  /** Só grava se a demanda ainda espera por este envio. */
  private async finish(
    job: TriageJob,
    write: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // A ordem de `projects.locks`: a organização antes da demanda e da fila
      await lockOrganization(tx, job.demandId);
      const [demand] = await tx.$queryRaw<{ stage: EtapaSubmissao }[]>`
        SELECT stage FROM demands WHERE id = ${job.demandId} FOR UPDATE`;
      const { count } = await tx.triageJob.deleteMany({
        where: { id: job.id },
      });
      if (count && demand?.stage === EtapaSubmissao.EM_TRIAGEM) {
        await write(tx);
      } else {
        this.logger.log(
          `Demanda ${job.demandId}: resultado descartado, o envio mudou durante a análise.`,
        );
      }
    });
  }

  /** `null` é um erro nosso, que também se tenta de novo sem limite. */
  private async postpone(
    job: TriageJob,
    failure: Failure | null,
    now: Date,
  ): Promise<void> {
    const after = (ms: number) => new Date(now.getTime() + ms);

    if (failure && UNUSABLE_ANSWERS.includes(failure.reason)) {
      const invalidOutputs = job.invalidOutputs + 1;
      const isLast = invalidOutputs >= MAX_INVALID_OUTPUTS;
      await this.update(job, {
        failures: 0,
        invalidOutputs,
        nextAttemptAt: after(INVALID_OUTPUT_WAIT_MS * invalidOutputs),
        ...(isLast && { flaggedAt: now }),
      });
      if (isLast) {
        this.logger.error(
          `Demanda ${job.demandId} parada na triagem depois de ${invalidOutputs} respostas sem uso (${failure.step} ${failure.reason}). Veja com triage:queue.`,
        );
      }
      return;
    }

    const waitMs = Math.max(
      Math.min(FIRST_WAIT_MS * 2 ** job.failures, MAX_WAIT_MS),
      failure?.retryAfterMs ?? 0,
    );
    if (failure?.reason === 'LIMITE_ATINGIDO') {
      this.quotaResetAt =
        now.getTime() + (failure.retryAfterMs ?? FIRST_WAIT_MS);
    }
    await this.update(job, {
      failures: job.failures + 1,
      nextAttemptAt: after(waitMs),
    });
  }

  /** `updateMany`: o envio pode ter sido retirado no meio. */
  private async update(
    job: TriageJob,
    data: Prisma.TriageJobUpdateManyMutationInput,
  ): Promise<void> {
    await this.prisma.triageJob.updateMany({ where: { id: job.id }, data });
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
