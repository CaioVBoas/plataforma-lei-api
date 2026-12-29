import { ForcaMatch, Prisma } from '@prisma/client';
import { taughtBy } from '../projects/projects.rules';
import {
  currentCoursesOf,
  matchableDemand,
  MOST_RECENT_FIRST,
} from './matchScope';

export const MAX_OPEN_AUTOMATIC_INVITATIONS = 3;
const SENDER = 'Indicação automática';

/** No cardápio e sem proposta do próprio docente. */
function openFor(
  professorId: number,
  matchable: Prisma.DemandWhereInput,
): Prisma.DemandWhereInput {
  return {
    AND: [matchable, { projects: { none: { course: taughtBy(professorId) } } }],
  };
}

function strongMatch(professorId: number) {
  return {
    strength: ForcaMatch.FORTE,
    course: currentCoursesOf(professorId),
  } satisfies Prisma.DemandMatchWhereInput;
}

/**
 * Ids das indicações automáticas que o docente vê: a demanda ainda está aberta
 * para ele e o match continua forte. Nunca mais que o limite.
 */
export async function visibleAutomaticInvitations(
  prisma: Prisma.TransactionClient,
  professorId: number,
): Promise<Set<number>> {
  const invitations = await prisma.demandInvitation.findMany({
    where: {
      professorId,
      automatic: true,
      demand: {
        AND: [
          openFor(professorId, await matchableDemand(prisma)),
          { matches: { some: strongMatch(professorId) } },
        ],
      },
    },
    orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
    take: MAX_OPEN_AUTOMATIC_INVITATIONS,
    select: { id: true },
  });
  return new Set(invitations.map(({ id }) => id));
}

/**
 * Cria as indicações que cabem no limite, pelas demandas mais recentes com match
 * forte. Uma demanda é indicada uma vez só a cada docente, e nunca quando já há
 * indicação do L.E.I. A transação precisa ter travado a linha do docente.
 */
export async function inviteStrongMatches(
  tx: Prisma.TransactionClient,
  professorId: number,
): Promise<void> {
  const matchable = await matchableDemand(tx);
  // Conta também a que espera um match novo: ela pode continuar forte
  const open = await tx.demandInvitation.count({
    where: {
      professorId,
      automatic: true,
      demand: {
        AND: [
          openFor(professorId, matchable),
          {
            OR: [
              { matches: { some: strongMatch(professorId) } },
              { matchJobs: { some: { professorId } } },
            ],
          },
        ],
      },
    },
  });
  if (open >= MAX_OPEN_AUTOMATIC_INVITATIONS) return;

  const demands = await tx.demand.findMany({
    where: {
      AND: [
        openFor(professorId, matchable),
        { matches: { some: strongMatch(professorId) } },
        { invitations: { none: { professorId } } },
      ],
    },
    orderBy: MOST_RECENT_FIRST,
    take: MAX_OPEN_AUTOMATIC_INVITATIONS - open,
    select: {
      id: true,
      matches: {
        where: strongMatch(professorId),
        orderBy: { courseId: 'asc' },
        take: 1,
        select: { reason: true },
      },
    },
  });
  // O e-mail de aviso entra aqui, na junção com a PLEI-98
  await tx.demandInvitation.createMany({
    data: demands.map((demand) => ({
      demandId: demand.id,
      professorId,
      fromName: SENDER,
      message: demand.matches[0].reason,
      automatic: true,
    })),
  });
}
