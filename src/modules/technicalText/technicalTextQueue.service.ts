import { Injectable } from '@nestjs/common';
import { EtapaSubmissao, Prisma, TechnicalTextJob } from '@prisma/client';
import { hasTeacherLeft } from '../../common/utils/activeAccount';
import { FoundPerson } from '../../common/utils/maskText';
import { PrismaService } from '../../database/prisma.service';
import { AiJobQueue, JobFailure, JobProgress } from '../ai/aiJobQueue';
import { AiQuota } from '../ai/aiQuota';
import { AiService } from '../ai/ai.service';
import { eraseRunTexts } from '../ai/runErasure';
import { ACTIVE_TEACHER } from '../matchmaking/matchScope';
import { lockOrganization } from '../projects/projects.locks';
import { TechnicalTextService } from './technicalText.service';

/** O que a fila precisa para desistir: a demanda e as pessoas já achadas. */
type Failure = JobFailure & { demandId: number; people: FoundPerson[] };

/** Troca o texto das tentativas que ficaram sem uso e sem nome. */
const ERASED = '[apagado]';

/** Escreve em segundo plano o que está em `technical_text_jobs`. */
@Injectable()
export class TechnicalTextQueue extends AiJobQueue<TechnicalTextJob, Failure> {
  constructor(
    prisma: PrismaService,
    private readonly technicalText: TechnicalTextService,
    private readonly ai: AiService,
    quota: AiQuota,
  ) {
    super(prisma, Prisma.raw('technical_text_jobs'), quota);
  }

  /** Na transação que grava a resposta, depois de gravá-la. */
  async answerSaved(
    tx: Prisma.TransactionClient,
    questionId: number,
  ): Promise<void> {
    if (!this.ai.isAvailable) return;
    const asked = await tx.demandQuestion.count({
      where: { id: questionId, teacher: ACTIVE_TEACHER },
    });
    if (!asked) return;
    // Resposta editada troca o id do pedido: a versão da anterior não vale
    await tx.$executeRaw`
      INSERT INTO technical_text_jobs ("questionId", "nextAttemptAt")
      VALUES (${questionId}, ${new Date()})
      ON CONFLICT ("questionId") DO UPDATE
      SET id = excluded.id, failures = 0, "invalidOutputs" = 0,
          "nextAttemptAt" = excluded."nextAttemptAt"`;
  }

  protected isPaused(): boolean {
    return !this.ai.isAvailable;
  }

  protected subject(job: TechnicalTextJob): string {
    return `Versão técnica da pergunta ${job.questionId}`;
  }

  protected save(id: number, progress: JobProgress): Promise<unknown> {
    return this.prisma.technicalTextJob.updateMany({
      where: { id },
      data: progress,
    });
  }

  protected async giveUp(
    job: TechnicalTextJob,
    _progress: JobProgress,
    failure: Failure,
  ): Promise<void> {
    await this.prisma.technicalTextJob.deleteMany({ where: { id: job.id } });
    // Com nome identificado, as tentativas já saíram dos nomes; sem ele, o texto todo sai
    if (!failure.people.length) {
      await this.ai.redactRuns(
        { demandId: failure.demandId, kind: 'TRADUCAO' },
        () => ERASED,
      );
    }
    this.logger.error(
      `${this.subject(job)}: desisti depois de respostas sem uso. O docente vê só o original.`,
    );
  }

  /**
   * A conta de um dos lados pode ser excluída durante a chamada, depois de
   * apagados os textos: o que a chamada gravou sai aqui.
   */
  protected async settle(job: TechnicalTextJob): Promise<void> {
    const question = await this.prisma.demandQuestion.findUnique({
      where: { id: job.questionId },
      select: { demandId: true, teacherId: true },
    });
    if (!question) return;
    const { demandId, teacherId } = question;
    await this.prisma.$transaction(async (tx) => {
      const teacherLeft = await hasTeacherLeft(tx, teacherId);
      await lockOrganization(tx, demandId);
      const partnerLeft = await tx.demand.count({
        where: { id: demandId, partner: { accountDeletedAt: { not: null } } },
      });
      if (teacherLeft || partnerLeft) {
        await eraseRunTexts(tx, { demandId }, ['TRADUCAO']);
      }
    });
  }

  protected async handle(job: TechnicalTextJob): Promise<Failure | undefined> {
    const question = await this.prisma.demandQuestion.findUnique({
      where: { id: job.questionId },
      include: {
        demand: {
          select: { partner: { select: { name: true, focalName: true } } },
        },
      },
    });
    if (!question?.answerText) {
      await this.prisma.technicalTextJob.deleteMany({ where: { id: job.id } });
      return;
    }

    const result = await this.technicalText.translate({
      demandId: question.demandId,
      question: question.text,
      answer: question.answerText,
      partner: question.demand.partner,
      isStillWanted: () => this.isStillWanted(job),
    });
    if (!result.ok && result.reason === 'CANCELADA') {
      await this.prisma.technicalTextJob.deleteMany({ where: { id: job.id } });
      this.logger.log(`${this.subject(job)}: o pedido perdeu o sentido.`);
      return;
    }
    if (!result.ok) {
      return {
        reason: result.reason,
        retryAfterMs: result.retryAfterMs,
        demandId: question.demandId,
        people: result.people,
      };
    }

    await this.prisma.$transaction(async (tx) => {
      // A mesma ordem de quem responde e de quem exclui a conta
      await lockOrganization(tx, question.demandId);
      const { count } = await tx.technicalTextJob.deleteMany({
        where: { id: job.id },
      });
      if (!count) return;
      await tx.demandQuestion.updateMany({
        where: { id: question.id },
        data: { technicalText: result.technicalText },
      });
    });
  }

  /** O pedido segue na fila, a demanda publicada e quem perguntou na plataforma. */
  private async isStillWanted(job: TechnicalTextJob): Promise<boolean> {
    const pending = await this.prisma.technicalTextJob.count({
      where: {
        id: job.id,
        question: {
          demand: { stage: EtapaSubmissao.PUBLICADA },
          teacher: ACTIVE_TEACHER,
        },
      },
    });
    return pending > 0;
  }
}
