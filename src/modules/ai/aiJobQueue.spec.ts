import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AiJob, AiJobQueue, JobFailure, JobProgress } from './aiJobQueue';
import { AiQuota } from './aiQuota';

const START = new Date('2026-12-29T12:00:00Z');
const MINUTE = 60_000;

class TestQueue extends AiJobQueue<AiJob, JobFailure> {
  readonly saved: { id: number; progress: JobProgress }[] = [];
  readonly handled: number[] = [];
  /** O que `handle` devolve para cada pedido. */
  failure: JobFailure | undefined;

  constructor(prisma: PrismaService, quota: AiQuota) {
    super(prisma, Prisma.raw('test_jobs'), quota);
  }

  protected isPaused(): boolean {
    return false;
  }

  protected subject(job: AiJob): string {
    return `Pedido ${job.id}`;
  }

  protected save(id: number, progress: JobProgress): Promise<unknown> {
    this.saved.push({ id, progress });
    return Promise.resolve();
  }

  protected giveUp(): Promise<void> {
    return Promise.resolve();
  }

  protected settle(): Promise<void> {
    return Promise.resolve();
  }

  protected handle(job: AiJob): Promise<JobFailure | undefined> {
    this.handled.push(job.id);
    return Promise.resolve(this.failure);
  }
}

/** Uma fila com os pedidos dados, entregues um a um como a tabela faria. */
function buildQueue(quota: AiQuota, pending: AiJob[]): TestQueue {
  const prisma = {
    $queryRaw: jest.fn(() => Promise.resolve(pending.splice(0, 1))),
  } as unknown as PrismaService;
  return new TestQueue(prisma, quota);
}

const job = (id: number): AiJob => ({ id, failures: 0, invalidOutputs: 0 });

describe('AiJobQueue (espera e cota)', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockReturnValue();
  });
  afterEach(() => jest.restoreAllMocks());

  it('espera o retryAfterMs pedido pelo provedor quando passa da espera crescente', async () => {
    const queue = buildQueue(new AiQuota(), [job(1)]);
    queue.failure = { reason: 'ERRO_PROVEDOR', retryAfterMs: 5 * MINUTE };

    await queue.runPending(() => START);

    expect(queue.saved).toEqual([
      {
        id: 1,
        progress: {
          failures: 1,
          nextAttemptAt: new Date(START.getTime() + 5 * MINUTE),
        },
      },
    ]);
  });

  it('a pausa por cota vale para as outras filas que dividem a cota', async () => {
    const quota = new AiQuota();
    const first = buildQueue(quota, [job(1)]);
    first.failure = { reason: 'LIMITE_ATINGIDO', retryAfterMs: 10 * MINUTE };
    const second = buildQueue(quota, [job(2)]);

    await first.runPending(() => START);
    await second.runPending(() => new Date(START.getTime() + MINUTE));
    expect(second.handled).toEqual([]);

    await second.runPending(() => new Date(START.getTime() + 10 * MINUTE));
    expect(second.handled).toEqual([2]);
  });

  it('cotas separadas não se afetam', async () => {
    const first = buildQueue(new AiQuota(), [job(1)]);
    first.failure = { reason: 'LIMITE_ATINGIDO', retryAfterMs: 10 * MINUTE };
    const second = buildQueue(new AiQuota(), [job(2)]);

    await first.runPending(() => START);
    await second.runPending(() => START);

    expect(second.handled).toEqual([2]);
  });
});
