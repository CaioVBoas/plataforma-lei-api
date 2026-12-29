import { EtapaSubmissao, Prisma, TriageJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

/** Falhas seguidas do provedor a partir das quais a demanda aparece como esperando demais. */
export const WAITING_TOO_LONG_FAILURES = 5;
/** Horas desde o envio a partir das quais a demanda aparece como esperando demais. */
export const WAITING_TOO_LONG_HOURS = 6;
const HOUR_MS = 60 * 60_000;

/** Os dois sinais de espera longa: falhas seguidas ou envio antigo. */
function longWait(now: Date): Prisma.TriageJobWhereInput[] {
  return [
    { failures: { gte: WAITING_TOO_LONG_FAILURES } },
    {
      demand: {
        submittedAt: {
          lte: new Date(now.getTime() - WAITING_TOO_LONG_HOURS * HOUR_MS),
        },
      },
    },
  ];
}

/** Demanda em análise, ainda na fila, que passou de um dos limites. */
function waitingTooLong(now: Date): Prisma.TriageJobWhereInput {
  return {
    flaggedAt: null,
    demand: { stage: EtapaSubmissao.EM_TRIAGEM },
    OR: longWait(now),
  };
}

/** Demanda em análise que a fila desistiu ou que está esperando demais. */
function stuck(now: Date): Prisma.TriageJobWhereInput {
  return {
    demand: { stage: EtapaSubmissao.EM_TRIAGEM },
    OR: [{ flaggedAt: { not: null } }, ...longWait(now)],
  };
}

/** Demandas em que a fila desistiu. A organização não consegue destravá-las. */
export function listFlagged(prisma: PrismaService): Promise<TriageJob[]> {
  return prisma.triageJob.findMany({
    where: { flaggedAt: { not: null } },
    orderBy: { flaggedAt: 'asc' },
  });
}

export interface WaitingTriage {
  demandId: number;
  submittedAt: Date | null;
  failures: number;
  /** Status da última execução de triagem em `ai_runs`; nulo sem execução. */
  lastRunStatus: string | null;
}

/**
 * Demandas em análise que a fila ainda não desistiu, mas que já passaram do
 * limite de falhas ou do prazo desde o envio. Não lê o texto de ninguém.
 */
export async function listWaitingTooLong(
  prisma: PrismaService,
  now: Date,
): Promise<WaitingTriage[]> {
  const jobs = await prisma.triageJob.findMany({
    where: waitingTooLong(now),
    include: { demand: { select: { submittedAt: true } } },
    orderBy: [{ demand: { submittedAt: 'asc' } }, { id: 'asc' }],
  });
  return Promise.all(
    jobs.map(async (job) => {
      const last = await prisma.aiRun.findFirst({
        where: { demandId: job.demandId, kind: 'TRIAGEM' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { status: true },
      });
      return {
        demandId: job.demandId,
        submittedAt: job.demand.submittedAt,
        failures: job.failures,
        lastRunStatus: last?.status ?? null,
      };
    }),
  );
}

/**
 * Volta do zero à fila a demanda parada ou esperando demais. Falso se ela não
 * está em nenhum dos dois casos. `nextAttemptAt` vai para agora: a próxima
 * execução da fila pega a demanda.
 */
export async function retryTriage(
  prisma: PrismaService,
  demandId: number,
  now = new Date(),
): Promise<boolean> {
  const { count } = await prisma.triageJob.updateMany({
    where: { demandId, ...stuck(now) },
    data: {
      flaggedAt: null,
      failures: 0,
      invalidOutputs: 0,
      nextAttemptAt: now,
    },
  });
  return count > 0;
}
