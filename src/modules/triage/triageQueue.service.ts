import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EtapaSubmissao, Prisma, TriageJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AiJobQueue, JobProgress } from '../ai/aiJobQueue';
import { AiQuota } from '../ai/aiQuota';
import { AiService } from '../ai/ai.service';
import { eraseRunTexts } from '../ai/runErasure';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { Notices } from '../notices/notices.service';
import { lockOrganization } from '../projects/projects.locks';
import { publishAsWritten, writeTriage } from './triageOutcome';
import { TriageService } from './triage.service';
import { TriageResult } from './triage.types';

/** Só nestes ambientes, sem IA, a demanda sai sem triagem. Ausente ou outro valor espera. */
const APP_ENVS_WITHOUT_AI = ['development', 'test'];

type Failure = Extract<TriageResult, { ok: false }>;

/** Tria em segundo plano o que está em `triage_jobs`. */
@Injectable()
export class TriageQueue extends AiJobQueue<TriageJob, Failure> {
  private readonly publishesWithoutAi: boolean;
  private reportedMissingAi = false;

  constructor(
    prisma: PrismaService,
    private readonly triage: TriageService,
    private readonly ai: AiService,
    private readonly notices: Notices,
    config: ConfigService,
    private readonly matchQueue: MatchQueue,
    quota: AiQuota,
  ) {
    super(
      prisma,
      Prisma.raw('triage_jobs'),
      quota,
      Prisma.sql`"flaggedAt" IS NULL`,
    );
    const appEnv = config.get<string>('APP_ENV');
    this.publishesWithoutAi =
      appEnv !== undefined && APP_ENVS_WITHOUT_AI.includes(appEnv);
  }

  /** Na transação do envio, com a linha da demanda travada. */
  async enqueue(tx: Prisma.TransactionClient, demandId: number): Promise<void> {
    await tx.triageJob.deleteMany({ where: { demandId } });
    await tx.triageJob.create({ data: { demandId } });
  }

  /**
   * Sem provedor, as demandas esperam em análise, salvo em development e test.
   * A fila nem as toca: configurada a IA, a API reinicia e todas andam na hora.
   */
  protected isPaused(): boolean {
    if (this.ai.isAvailable || this.publishesWithoutAi) return false;
    if (!this.reportedMissingAi) {
      this.reportedMissingAi = true;
      this.logger.error(
        'IA não configurada (AI_PROVIDER) e APP_ENV não é development nem test: nenhuma demanda enviada sai da análise até a API reiniciar com a IA.',
      );
    }
    return true;
  }

  protected subject(job: TriageJob): string {
    return `Demanda ${job.demandId}`;
  }

  protected save(id: number, progress: JobProgress): Promise<unknown> {
    return this.prisma.triageJob.updateMany({
      where: { id },
      data: progress,
    });
  }

  protected async giveUp(
    job: TriageJob,
    progress: JobProgress,
    failure: Failure,
    now: Date,
  ): Promise<void> {
    await this.prisma.triageJob.updateMany({
      where: { id: job.id },
      data: { ...progress, flaggedAt: now },
    });
    this.logger.error(
      `Demanda ${job.demandId} parada na triagem depois de ${progress.invalidOutputs} respostas sem uso (${failure.step} ${failure.reason}). Veja com triage:queue.`,
    );
  }

  /**
   * A conta pode ser excluída durante a análise, depois de apagados os textos:
   * o que a chamada em andamento gravou sai aqui.
   */
  protected async settle({ demandId }: TriageJob): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Espera uma exclusão que ainda não confirmou
      await lockOrganization(tx, demandId);
      const departed = await tx.demand.count({
        where: { id: demandId, partner: { accountDeletedAt: { not: null } } },
      });
      if (departed) await eraseRunTexts(tx, { demandId }, ['TRIAGEM']);
    });
  }

  protected async handle(job: TriageJob): Promise<Failure | undefined> {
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

    const { triage } = result;
    await this.finish(job, async (tx) => {
      await writeTriage(
        tx,
        this.notices,
        demand.id,
        demand.triageAnswers,
        triage,
      );
      if (triage.decision === 'PUBLICAR') {
        await this.matchQueue.demandPublished(tx, demand.id);
      }
    });
    this.matchQueue.wake();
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
}
