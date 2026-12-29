import { Injectable } from '@nestjs/common';
import { Prisma, TechnicalTextJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AiJobQueue, JobFailure, JobProgress } from '../ai/aiJobQueue';
import { AiService } from '../ai/ai.service';
import { TechnicalTextService } from './technicalText.service';

/** Escreve em segundo plano o que está em `technical_text_jobs`. */
@Injectable()
export class TechnicalTextQueue extends AiJobQueue<TechnicalTextJob> {
  constructor(
    prisma: PrismaService,
    private readonly technicalText: TechnicalTextService,
    private readonly ai: AiService,
  ) {
    super(prisma, Prisma.raw('technical_text_jobs'));
  }

  /** Na transação que grava a resposta, depois de gravá-la. */
  async answerSaved(
    tx: Prisma.TransactionClient,
    questionId: number,
  ): Promise<void> {
    if (!this.ai.isAvailable) return;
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

  protected async giveUp(job: TechnicalTextJob): Promise<void> {
    await this.prisma.technicalTextJob.deleteMany({ where: { id: job.id } });
    this.logger.error(
      `${this.subject(job)}: desisti depois de respostas sem uso. O docente vê só o original.`,
    );
  }

  protected async handle(
    job: TechnicalTextJob,
  ): Promise<JobFailure | undefined> {
    const question = await this.prisma.demandQuestion.findUnique({
      where: { id: job.questionId },
    });
    if (!question?.answerText) {
      await this.prisma.technicalTextJob.deleteMany({ where: { id: job.id } });
      return;
    }

    const result = await this.technicalText.translate({
      demandId: question.demandId,
      question: question.text,
      answer: question.answerText,
    });
    if (!result.ok) return result;

    await this.prisma.$transaction(async (tx) => {
      // A mesma ordem de quem responde: primeiro a pergunta, depois a fila
      await tx.$queryRaw`SELECT id FROM demand_questions WHERE id = ${question.id} FOR UPDATE`;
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
}
