import { TriageJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

/** Demandas em que a fila desistiu. A organização não consegue destravá-las. */
export function listFlagged(prisma: PrismaService): Promise<TriageJob[]> {
  return prisma.triageJob.findMany({
    where: { flaggedAt: { not: null } },
    orderBy: { flaggedAt: 'asc' },
  });
}

/** Volta do zero à fila. Falso se a demanda não estava parada. */
export async function retryFlagged(
  prisma: PrismaService,
  demandId: number,
): Promise<boolean> {
  const { count } = await prisma.triageJob.updateMany({
    where: { demandId, flaggedAt: { not: null } },
    data: {
      flaggedAt: null,
      failures: 0,
      invalidOutputs: 0,
      nextAttemptAt: new Date(),
    },
  });
  return count > 0;
}
