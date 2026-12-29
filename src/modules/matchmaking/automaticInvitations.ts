import { ForcaMatch, Prisma } from '@prisma/client';
import type { Notices } from '../notices/notices.service';
import { lockInvitations } from '../projects/projects.locks';
import { taughtBy } from '../projects/projects.rules';
import {
  ACTIVE_TEACHER,
  currentCoursesOf,
  matchableDemand,
  MOST_RECENT_FIRST,
} from './matchScope';

export const MAX_OPEN_AUTOMATIC_INVITATIONS = 3;
const SENDER = 'Indicação automática';

/** No cardápio e sem proposta do próprio docente, em qualquer estágio. */
function openFor(
  professorId: number,
  matchable: Prisma.DemandWhereInput,
): Prisma.DemandWhereInput {
  return {
    AND: [matchable, { projects: { none: { course: taughtBy(professorId) } } }],
  };
}

function invitableMatch(professorId: number, strengths: ForcaMatch[]) {
  return {
    strength: { in: strengths },
    course: currentCoursesOf(professorId),
  } satisfies Prisma.DemandMatchWhereInput;
}

/**
 * Ids das indicações automáticas que o docente vê: a demanda ainda está aberta
 * para ele e o match continua no limiar. Nunca mais que o limite.
 */
export async function visibleAutomaticInvitations(
  prisma: Prisma.TransactionClient,
  professorId: number,
  strengths: ForcaMatch[],
  withSeat?: Set<number>,
): Promise<Set<number>> {
  const invitations = await prisma.demandInvitation.findMany({
    where: {
      professorId,
      automatic: true,
      demand: {
        AND: [
          openFor(professorId, await matchableDemand(prisma, withSeat)),
          { matches: { some: invitableMatch(professorId, strengths) } },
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
 * A indicação segue aberta ao docente e o match dele está sendo refeito: ela
 * pode voltar a aparecer.
 */
export async function isAwaitingMatch(
  prisma: Prisma.TransactionClient,
  professorId: number,
  invitationId: number,
): Promise<boolean> {
  const waiting = await prisma.demandInvitation.count({
    where: {
      id: invitationId,
      professorId,
      automatic: true,
      demand: {
        AND: [
          openFor(professorId, await matchableDemand(prisma)),
          { matchJobs: { some: { professorId } } },
        ],
      },
    },
  });
  return waiting > 0;
}

/**
 * Preenche as vagas de indicação de cada docente com os matches no limiar já
 * calculados. Pode ser chamada depois de qualquer mudança que abra ou feche uma
 * vaga, na mesma transação.
 */
export async function inviteMatches(
  tx: Prisma.TransactionClient,
  professorIds: number[],
  strengths: ForcaMatch[],
  notices: Notices,
): Promise<void> {
  if (!professorIds.length) return;
  await lockInvitations(tx);
  // Lidos depois da trava: quem saiu enquanto ela era esperada fica de fora
  const teachers = await tx.professor.findMany({
    where: { id: { in: professorIds }, ...ACTIVE_TEACHER },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  if (!teachers.length) return;
  const matchable = await matchableDemand(tx);
  for (const { id } of teachers) {
    await inviteTeacher(tx, id, matchable, strengths, notices);
  }
}

/**
 * Cria as indicações que cabem no limite: primeiro pelos matches mais fortes e,
 * dentro de cada força, pelas demandas mais recentes. Uma demanda é indicada uma
 * vez só a cada docente, e nunca quando já há indicação do L.E.I.
 */
async function inviteTeacher(
  tx: Prisma.TransactionClient,
  professorId: number,
  matchable: Prisma.DemandWhereInput,
  strengths: ForcaMatch[],
  notices: Notices,
): Promise<void> {
  // Conta também a que espera um match novo: ela pode continuar valendo
  const open = await tx.demandInvitation.count({
    where: {
      professorId,
      automatic: true,
      demand: {
        AND: [
          openFor(professorId, matchable),
          {
            OR: [
              { matches: { some: invitableMatch(professorId, strengths) } },
              { matchJobs: { some: { professorId } } },
            ],
          },
        ],
      },
    },
  });
  const free = MAX_OPEN_AUTOMATIC_INVITATIONS - open;
  const chosen: { demandId: number; reason: string }[] = [];
  for (const strength of strengths) {
    if (chosen.length >= free) break;
    const match = invitableMatch(professorId, [strength]);
    const demands = await tx.demand.findMany({
      where: {
        AND: [
          openFor(professorId, matchable),
          { matches: { some: match } },
          { invitations: { none: { professorId } } },
          { id: { notIn: chosen.map(({ demandId }) => demandId) } },
        ],
      },
      orderBy: MOST_RECENT_FIRST,
      take: free - chosen.length,
      select: {
        id: true,
        matches: {
          where: match,
          orderBy: { courseId: 'asc' },
          take: 1,
          select: { reason: true },
        },
      },
    });
    chosen.push(
      ...demands.map(({ id, matches }) => ({
        demandId: id,
        reason: matches[0].reason,
      })),
    );
  }
  if (!chosen.length) return;
  const created = await tx.demandInvitation.createManyAndReturn({
    data: chosen.map(({ demandId, reason }) => ({
      demandId,
      professorId,
      fromName: SENDER,
      message: reason,
      automatic: true,
    })),
    select: { id: true },
  });
  for (const { id } of created) {
    await notices.invited(tx, id);
  }
}
