import { EtapaSubmissao, Prisma } from '@prisma/client';
import { DELETED_EMAIL_DOMAIN } from '../../common/utils/deletedAccount';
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

/** Quem excluiu a conta segue dono das turmas antigas, mas não recebe match. */
export const ACTIVE_TEACHER = {
  NOT: { user: { email: { endsWith: DELETED_EMAIL_DOMAIN } } },
} satisfies Prisma.ProfessorWhereInput;

/**
 * Demandas do cardápio que vale a pena comparar. Sem competência, a demanda não
 * passou pela triagem e o título ainda é o começo do texto da organização. A
 * vaga é a mesma regra do cardápio, por isso a consulta ao banco.
 */
export async function matchableDemand(
  db: Prisma.TransactionClient,
  withSeat?: Set<number>,
) {
  return {
    stage: EtapaSubmissao.PUBLICADA,
    skills: { some: {} },
    id: { in: [...(withSeat ?? (await findDemandIdsWithSeat(db)))] },
  } satisfies Prisma.DemandWhereInput;
}

export const MOST_RECENT_FIRST = [
  { publishedAt: { sort: 'desc', nulls: 'last' } },
  { id: 'desc' },
] satisfies Prisma.DemandOrderByWithRelationInput[];
