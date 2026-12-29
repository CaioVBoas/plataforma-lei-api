import {
  AcademicCalendar,
  EstagioProjeto,
  ParteProjeto,
  Prisma,
} from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { recifeDay, toDay } from '../../common/utils/recifeDay';
import {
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

/**
 * Toda mudança de estágio passa por esta trava, na linha da organização. Quem
 * espera precisa reler o projeto e as vagas depois dela: o que foi lido antes
 * pode já não valer.
 */
export async function lockOrganization(
  tx: Prisma.TransactionClient,
  demandId: number,
): Promise<void> {
  await tx.$queryRaw`SELECT p.id FROM partners p JOIN demands d ON d."partnerId" = p.id WHERE d.id = ${demandId} FOR UPDATE OF p`;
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

/** Dados de quem encerra a proposta por recusa ou desistência. */
export function endingData(
  stage: EstagioProjeto,
  action: 'refuse' | 'withdraw',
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

/** Calendário da turma, desde que o prazo de vínculo não tenha passado. */
export async function requireOpenSemester(
  tx: Prisma.TransactionClient,
  semester: string,
  now: Date,
): Promise<AcademicCalendar> {
  const calendar = await tx.academicCalendar.findUnique({
    where: { semester },
  });
  if (!calendar) {
    throw new BusinessRuleException(
      'Não há calendário acadêmico para o semestre da disciplina.',
    );
  }
  // O dia do prazo ainda vale, até a meia-noite de Recife.
  if (recifeDay(now) > toDay(calendar.linkDeadline)) {
    throw new BusinessRuleException(
      'O prazo semestral para vincular projetos já encerrou.',
    );
  }
  return calendar;
}
