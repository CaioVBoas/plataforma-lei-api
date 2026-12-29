import { EtapaSubmissao, Prisma } from '@prisma/client';
import { AVAILABLE_DEMAND, taughtBy } from '../projects/projects.rules';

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
 * passou pela triagem e o título ainda é o começo do texto da organização.
 */
export const MATCHABLE_DEMAND = {
  stage: EtapaSubmissao.PUBLICADA,
  ...AVAILABLE_DEMAND,
  skills: { some: {} },
} satisfies Prisma.DemandWhereInput;

export const MOST_RECENT_FIRST = [
  { publishedAt: { sort: 'desc', nulls: 'last' } },
  { id: 'desc' },
] satisfies Prisma.DemandOrderByWithRelationInput[];
