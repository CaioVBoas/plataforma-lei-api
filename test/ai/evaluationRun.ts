// O que as avaliações têm em comum: registro sem banco, espera de cota e arquivo
import { mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../src/database/prisma.service';
import { AiFailure } from '../../src/modules/ai/ai.service';

export const RUNS_DIR = 'test/ai/runs';
/** O limite por minuto passa em até um minuto; mais que isso é a cota do dia. */
const MAX_QUOTA_WAIT_MS = 65_000;
const MAX_QUOTA_WAITS = 3;
/** O modelo gratuito fica sobrecarregado (503) por alguns minutos. */
export const OVERLOAD_WAIT_MS = 60_000;

export type RunRow = Prisma.AiRunUncheckedCreateInput;

/** No lugar do banco: a avaliação não precisa de Postgres. */
export class RunRecorder {
  rows: RunRow[] = [];
  readonly prisma = {
    aiRun: {
      create: ({ data }: { data: RunRow }) =>
        Promise.resolve({ id: this.rows.push(data) }),
    },
  } as unknown as PrismaService;
}

/** A mensagem é a espera pedida, em milissegundos. */
export class QuotaReached extends Error {}

/** Lança erro quando repetir o caso agora não adianta; senão, descreve a falha. */
export function describeFailure(
  { reason, retryAfterMs }: Pick<AiFailure, 'reason' | 'retryAfterMs'>,
  rows: RunRow[],
): string {
  const lastError = rows.at(-1)?.error;
  if (reason === 'LIMITE_ATINGIDO') {
    throw new QuotaReached(String(retryAfterMs ?? MAX_QUOTA_WAIT_MS));
  }
  if (lastError?.startsWith('HTTP 503')) {
    throw new QuotaReached(String(OVERLOAD_WAIT_MS));
  }
  if (lastError?.startsWith('HTTP 4')) {
    throw new Error(`O provedor recusou a chamada: ${lastError}`);
  }
  const errors = rows.map(({ error }) => error).filter(Boolean);
  return `${reason}: ${errors.join(' / ')}`;
}

export async function waitingForQuota<T>(action: () => Promise<T>): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return await action();
    } catch (error) {
      const waitMs =
        error instanceof QuotaReached ? Number(error.message) : NaN;
      if (!(waitMs <= MAX_QUOTA_WAIT_MS) || waits === MAX_QUOTA_WAITS) {
        throw error;
      }
      console.log(
        `Limite ou sobrecarga do provedor: esperando ${Math.ceil(waitMs / 1000)} s`,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

export function save(path: string, run: object) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(run, null, 2));
}
