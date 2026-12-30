import {
  EstagioProjeto,
  EtapaSubmissao,
  ParteProjeto,
  Prisma,
} from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { recifeDay, toDay } from '../../common/utils/recifeDay';
import {
  CalendarDates,
  OptionalCalendarDates,
  requireCourseDates,
} from '../calendar/courseDates';
import {
  COUNTING_PROJECT,
  LINKED_PROJECT,
  hasSeat,
  nextStage,
  PARTNER_LOAD,
  ProjectAction,
} from './projects.rules';

const STAGE_REFUSAL: Record<EstagioProjeto, string> = {
  [EstagioProjeto.ENVIADA]:
    'Esta proposta ainda espera a resposta da organização.',
  [EstagioProjeto.EM_NEGOCIACAO]: 'Esta proposta já foi aceita.',
  [EstagioProjeto.REGISTRADA]:
    'O projeto já está registrado no SIGAA. Não dá mais para desistir nem mudar a resposta.',
  [EstagioProjeto.RECUSADA]: 'Esta proposta foi recusada pela organização.',
  [EstagioProjeto.DESISTIDA]: 'Esta proposta foi encerrada por desistência.',
};

/** Recusa que explica em que pé a proposta está. */
export const stageRefusal = (stage: EstagioProjeto) =>
  new BusinessRuleException(STAGE_REFUSAL[stage]);

/** `nextStage` que recusa com 422 quando a ação não vale. */
export function requireNextStage(
  stage: EstagioProjeto,
  action: ProjectAction,
  by: ParteProjeto,
): EstagioProjeto {
  const next = nextStage(stage, action, by);
  if (!next) throw stageRefusal(stage);
  return next;
}

/** Demandas em que a organização ainda pode receber uma turma. */
export async function findDemandIdsWithSeat(
  db: Prisma.TransactionClient,
  where: Prisma.PartnerWhereInput = {},
): Promise<Set<number>> {
  const partners = await db.partner.findMany({ where, select: PARTNER_LOAD });
  return new Set(
    partners.flatMap((partner) =>
      partner.demands.map(({ id }) => id).filter((id) => hasSeat(partner, id)),
    ),
  );
}

export async function demandHasSeat(
  db: Prisma.TransactionClient,
  demandId: number,
): Promise<boolean> {
  const ids = await findDemandIdsWithSeat(db, {
    demands: { some: { id: demandId } },
  });
  return ids.has(demandId);
}

/**
 * Compare o cardápio de antes e depois de uma mudança: chame antes, na mesma
 * transação, e o que ela devolve depois.
 */
export async function trackSeats(
  tx: Prisma.TransactionClient,
  partners: Prisma.PartnerWhereInput,
): Promise<() => Promise<{ opened: number[]; closed: number[] }>> {
  // A mudança pode apagar o que o filtro usa; os ids são lidos antes.
  const found = await tx.partner.findMany({
    where: partners,
    select: { id: true },
  });
  const where = { id: { in: found.map(({ id }) => id) } };
  const before = await findDemandIdsWithSeat(tx, where);

  return async () => {
    const after = await findDemandIdsWithSeat(tx, where);
    return {
      opened: [...after].filter((id) => !before.has(id)),
      closed: [...before].filter((id) => !after.has(id)),
    };
  };
}

/** Dados de quem encerra a proposta. */
export function endingData(
  stage: EstagioProjeto,
  action: 'refuse' | 'withdraw' | 'leave',
  by: ParteProjeto,
  reason?: string,
) {
  return {
    stage: requireNextStage(stage, action, by),
    endedAt: new Date(),
    endedBy: by,
    endReason: reason?.trim() || null,
  } satisfies Prisma.ProjectUpdateInput;
}

/**
 * Encerra o que ficaria aberto sem uma das partes, que está excluindo a conta.
 * Chame com as organizações desses projetos travadas. Devolve os ids do que
 * encerrou, para quem chamou avisar o outro lado.
 */
export async function endProjectsOnLeave(
  tx: Prisma.TransactionClient,
  where: Prisma.ProjectWhereInput,
  by: ParteProjeto,
): Promise<number[]> {
  const stages = Object.values(EstagioProjeto).filter((stage) =>
    nextStage(stage, 'leave', by),
  );
  const open = await tx.project.findMany({
    where: { AND: [where, { stage: { in: stages } }] },
    select: { id: true },
  });
  const ids = open.map(({ id }) => id);
  await tx.project.updateMany({
    where: { id: { in: ids } },
    data: endingData(stages[0], 'leave', by),
  });
  return ids;
}

/**
 * Pausa os projetos registrados de turmas que ficaram sem docente. Chame com as
 * organizações deles travadas. Devolve os ids do que pausou.
 */
export async function pauseProjectsOnLeave(
  tx: Prisma.TransactionClient,
  where: Prisma.ProjectWhereInput,
): Promise<number[]> {
  const running = await tx.project.findMany({
    where: {
      AND: [where, COUNTING_PROJECT, { stage: EstagioProjeto.REGISTRADA }],
    },
    select: { id: true },
  });
  const ids = running.map(({ id }) => id);
  await tx.project.updateMany({
    where: { id: { in: ids } },
    data: { pausedAt: new Date() },
  });
  return ids;
}

/**
 * Demanda de organização que excluiu a conta nunca volta ao cardápio: quando
 * nenhuma turma a ocupa mais, vira rascunho. Chame depois de qualquer mudança
 * que possa liberar o lugar, com a organização travada. Sem turma nenhuma, as
 * perguntas e respostas da triagem e as versões técnicas também saem.
 */
export async function hideDemandsOfDeletedPartners(
  tx: Prisma.TransactionClient,
  where: Prisma.DemandWhereInput,
): Promise<void> {
  const leaving = {
    AND: [
      where,
      {
        stage: { not: EtapaSubmissao.RASCUNHO },
        partner: { accountDeletedAt: { not: null } },
        projects: { none: COUNTING_PROJECT },
      },
    ],
  } satisfies Prisma.DemandWhereInput;
  // Antes da mudança de estágio, que o filtro usa. Turma que já encerrou o
  // projeto leu as perguntas: ficam.
  await tx.triageAnswer.deleteMany({
    where: {
      demand: { AND: [leaving, { projects: { none: LINKED_PROJECT } }] },
    },
  });
  await tx.demandQuestion.updateMany({
    where: {
      demand: { AND: [leaving, { projects: { none: LINKED_PROJECT } }] },
    },
    data: { technicalText: null },
  });
  await tx.demand.updateMany({
    where: leaving,
    data: { stage: EtapaSubmissao.RASCUNHO },
  });
}

/** Datas da turma, desde que o prazo de vínculo não tenha passado. */
export async function requireOpenSemester(
  tx: Prisma.TransactionClient,
  course: OptionalCalendarDates & { semester: string },
  now: Date,
): Promise<CalendarDates & { startsAt: Date }> {
  const calendar = await tx.academicCalendar.findUnique({
    where: { semester: course.semester },
  });
  if (!calendar) {
    throw new BusinessRuleException(
      'Não há calendário acadêmico para o semestre da turma.',
    );
  }
  const dates = requireCourseDates(course, calendar);
  // O dia do prazo ainda vale, até a meia-noite de Recife.
  if (recifeDay(now) > toDay(dates.linkDeadline)) {
    throw new BusinessRuleException(
      'O prazo semestral para vincular projetos já encerrou.',
    );
  }
  return { startsAt: calendar.startsAt, ...dates };
}
