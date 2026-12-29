import { EtapaSubmissao, Prisma } from '@prisma/client';
import { taughtBy } from '../projects/projects.rules';
import { findDemandIdsWithSeat } from '../projects/projects.workflow';

export const CURRENT_COURSE = {
  calendar: { is: { isCurrent: true } },
} satisfies Prisma.CourseWhereInput;

export function currentCoursesOf(professorId: number) {
  return {
    ...taughtBy(professorId),
    ...CURRENT_COURSE,
  } satisfies Prisma.CourseWhereInput;
}

/**
 * Demandas do cardápio que vale a pena comparar. Sem competência, a demanda não
 * passou pela triagem e o título ainda é o começo do texto da organização. A
 * vaga é a mesma regra do cardápio, por isso a consulta ao banco.
 */
export async function matchableDemand(db: Prisma.TransactionClient) {
  return {
    stage: EtapaSubmissao.PUBLICADA,
    skills: { some: {} },
    id: { in: [...(await findDemandIdsWithSeat(db))] },
  } satisfies Prisma.DemandWhereInput;
}

export const MOST_RECENT_FIRST = [
  { publishedAt: { sort: 'desc', nulls: 'last' } },
  { id: 'desc' },
] satisfies Prisma.DemandOrderByWithRelationInput[];
