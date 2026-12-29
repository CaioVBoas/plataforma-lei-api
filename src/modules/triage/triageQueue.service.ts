import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EtapaSubmissao, Prisma, TriageJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AiJobQueue, JobProgress } from '../ai/aiJobQueue';
import { AiQuota } from '../ai/aiQuota';
import { AiService } from '../ai/ai.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { publishAsWritten, writeTriage } from './triageOutcome';
import { TriageService } from './triage.service';
import { TriageResult } from './triage.types';

type Failure = Extract<TriageResult, { ok: false }>;

/** Tria em segundo plano o que está em `triage_jobs`. */
@Injectable()
export class TriageQueue extends AiJobQueue<TriageJob, Failure> {
  private readonly isProduction: boolean;
  private reportedMissingAi = false;

  constructor(
    prisma: PrismaService,
    private readonly triage: TriageService,
    private readonly ai: AiService,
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
    this.isProduction = config.get<string>('APP_ENV') === 'production';
  }

  /** Na transação do envio, com a linha da demanda travada. */
  async enqueue(tx: Prisma.TransactionClient, demandId: number): Promise<void> {
    await tx.triageJob.deleteMany({ where: { demandId } });
    await tx.triageJob.create({ data: { demandId } });
  }

  /**
   * Em produção, sem provedor, as demandas esperam em análise. A fila nem as
   * toca: configurada a IA, a API reinicia e todas andam na hora.
   */
  protected isPaused(): boolean {
    if (this.ai.isAvailable || !this.isProduction) return false;
    if (!this.reportedMissingAi) {
      this.reportedMissingAi = true;
      this.logger.error(
        'IA não configurada (AI_PROVIDER): nenhuma demanda enviada sai da análise até a API reiniciar com ela.',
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

  protected async handle(job: TriageJob): Promise<Failure | undefined> {
    const demand = await this.prisma.demand.findUnique({
      where: { id: job.demandId },
      include: { triageAnswers: { orderBy: { id: 'asc' } } },
    });
    if (demand?.stage !== EtapaSubmissao.EM_TRIAGEM) {
      await this.prisma.triageJob.deleteMany({ where: { id: job.id } });
      return;
    }

    if (!this.ai.isAvailable && !this.isProduction) {
      this.logger.warn(
        `Demanda ${demand.id} publicada sem triagem: AI_PROVIDER não configurado.`,
      );
      await this.finish(job, (tx) => publishAsWritten(tx, demand.id));
      return;
    }

    const result = await this.triage.triage({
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
    });
    if (!result.ok) return result;

    const { triage } = result;
    await this.finish(job, async (tx) => {
      await writeTriage(tx, demand.id, demand.triageAnswers, triage);
      if (triage.decision === 'PUBLICAR') {
        await this.matchQueue.demandPublished(tx, demand.id);
      }
    });
    this.matchQueue.wake();
  }

  /** Só grava se a demanda ainda espera por este envio. */
  private async finish(
    job: TriageJob,
    write: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // A mesma ordem do envio: primeiro a demanda, depois a fila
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
