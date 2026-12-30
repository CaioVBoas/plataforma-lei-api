import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AiFailure } from './ai.service';
import { AiQuota } from './aiQuota';

const TICK_MS = 15_000;
/**
 * Enquanto um processo cuida de um pedido, renova a reserva. Se ele morrer,
 * outro o pega quando a reserva vence.
 */
const LEASE_MS = 2 * 60_000;
const RENEW_MS = 30_000;
const FIRST_WAIT_MS = 60_000;
const MAX_WAIT_MS = 60 * 60_000;
export const MAX_INVALID_OUTPUTS = 3;
const INVALID_OUTPUT_WAIT_MS = 10 * 60_000;

const UNUSABLE_ANSWERS = ['SAIDA_INVALIDA', 'BLOQUEADO'];

export interface AiJob {
  id: number;
  failures: number;
  invalidOutputs: number;
}

export type JobFailure = Pick<AiFailure, 'reason' | 'retryAfterMs'>;

export interface JobProgress {
  failures?: number;
  invalidOutputs?: number;
  nextAttemptAt: Date;
}

/**
 * Trabalho de IA em segundo plano, um pedido por vez, com a fila numa tabela.
 * A tabela precisa de `id`, `failures`, `invalidOutputs` e `nextAttemptAt`.
 */
export abstract class AiJobQueue<
  Job extends AiJob,
  Failure extends JobFailure = JobFailure,
>
  implements OnModuleInit, OnModuleDestroy
{
  protected readonly logger: Logger;
  private timer?: NodeJS.Timeout;
  private running = false;

  protected constructor(
    protected readonly prisma: PrismaService,
    private readonly table: Prisma.Sql,
    /** A cota do provedor, compartilhada pelas filas: esgotada, todas esperam. */
    protected readonly quota: AiQuota,
    /** Que linhas podem ser reservadas. */
    private readonly claimable = Prisma.sql`TRUE`,
  ) {
    this.logger = new Logger(new.target.name);
  }

  protected abstract isPaused(): boolean;
  /** Depois de cada pedido, com ou sem falha. */
  protected abstract settle(job: Job): Promise<void>;
  /** Faz o pedido e o apaga da fila. Devolve a falha, se ele precisar esperar. */
  protected abstract handle(job: Job): Promise<Failure | undefined>;
  /** Do que o pedido trata, para o log. Sem texto de usuário. */
  protected abstract subject(job: Job): string;
  /** Com `updateMany`: o pedido pode ter sido retirado no meio. */
  protected abstract save(id: number, progress: JobProgress): Promise<unknown>;
  /** A IA respondeu sem uso vezes demais. */
  protected abstract giveUp(
    job: Job,
    progress: JobProgress,
    failure: Failure,
    now: Date,
  ): Promise<void>;

  onModuleInit() {
    this.timer = setInterval(() => this.wake(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Depois da transação que pôs na fila, para não esperar o próximo passo. */
  wake(): void {
    void this.runPending();
  }

  /** `clock` existe para o teste andar no tempo. */
  async runPending(clock = () => new Date()): Promise<void> {
    if (this.running || this.isPaused()) return;
    this.running = true;
    try {
      while (clock().getTime() >= this.quota.resetAtMs) {
        const job = await this.claim(clock());
        if (!job) return;
        await this.process(job, clock);
      }
    } catch (error) {
      this.logger.error(`Falha na fila: ${errorName(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** `SKIP LOCKED`: dois processos nunca reservam a mesma linha. */
  private async claim(now: Date): Promise<Job | undefined> {
    const lease = new Date(now.getTime() + LEASE_MS);
    const [job] = await this.prisma.$queryRaw<Job[]>`
      UPDATE ${this.table} SET "nextAttemptAt" = ${lease}
      WHERE id = (
        SELECT id FROM ${this.table}
        WHERE ${this.claimable} AND "nextAttemptAt" <= ${now}
        ORDER BY "nextAttemptAt", id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *`;
    return job;
  }

  private async process(job: Job, clock: () => Date): Promise<void> {
    const renewal = setInterval(() => void this.renew(job, clock()), RENEW_MS);
    renewal.unref();
    try {
      const failure = await this.handle(job);
      if (failure) await this.postpone(job, failure, clock());
    } catch (error) {
      // Só o tipo: a mensagem do Prisma pode citar o texto gravado
      this.logger.error(
        `${this.subject(job)}: o trabalho parou no meio (${errorName(error)}).`,
      );
      await this.postpone(job, null, clock());
    } finally {
      clearInterval(renewal);
      await this.settle(job);
    }
  }

  private async renew(job: Job, now: Date): Promise<void> {
    try {
      await this.save(job.id, {
        nextAttemptAt: new Date(now.getTime() + LEASE_MS),
      });
    } catch (error) {
      this.logger.warn(
        `${this.subject(job)}: reserva não renovada (${errorName(error)}).`,
      );
    }
  }

  /** `null` é um erro nosso, que também se tenta de novo sem limite. */
  private async postpone(
    job: Job,
    failure: Failure | null,
    now: Date,
  ): Promise<void> {
    const after = (ms: number) => new Date(now.getTime() + ms);

    if (failure && UNUSABLE_ANSWERS.includes(failure.reason)) {
      const invalidOutputs = job.invalidOutputs + 1;
      const progress = {
        failures: 0,
        invalidOutputs,
        nextAttemptAt: after(INVALID_OUTPUT_WAIT_MS * invalidOutputs),
      };
      if (invalidOutputs >= MAX_INVALID_OUTPUTS) {
        await this.giveUp(job, progress, failure, now);
      } else {
        await this.save(job.id, progress);
      }
      return;
    }

    const waitMs = Math.max(
      Math.min(FIRST_WAIT_MS * 2 ** job.failures, MAX_WAIT_MS),
      failure?.retryAfterMs ?? 0,
    );
    if (failure?.reason === 'LIMITE_ATINGIDO') {
      this.quota.pauseUntil(
        now.getTime() + (failure.retryAfterMs ?? FIRST_WAIT_MS),
      );
    }
    await this.save(job.id, {
      failures: job.failures + 1,
      nextAttemptAt: after(waitMs),
    });
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
