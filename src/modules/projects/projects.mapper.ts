import { AdocaoResultado, Prisma } from '@prisma/client';
import { ProjectDto } from './dto/project.dto';
import { toStageFields } from './projects.stages';
import { toAdoption, toStep } from './projects.steps';

/** O que se lê do projeto para o docente. A autoria dos textos é interna. */
export const projectView = {
  include: {
    // O contrato da turma no projeto não muda: datas e cadeira saem em /disciplines
    course: {
      omit: {
        catalogCourseId: true,
        linkDeadline: true,
        midtermAt: true,
        finalAt: true,
        endsAt: true,
      },
    },
    demand: {
      select: {
        id: true,
        title: true,
        partnerId: true,
        level: true,
        partner: { select: { accountDeletedAt: true } },
      },
    },
    milestones: { orderBy: { id: 'asc' } },
    proposalSections: { orderBy: { order: 'asc' } },
    workloads: { orderBy: { id: 'asc' } },
  },
  omit: { messageAuthorId: true, endReasonAuthorId: true },
} satisfies Prisma.ProjectDefaultArgs;

export type ProjectDetail = Prisma.ProjectGetPayload<typeof projectView>;

/** Visão do docente: traduz estágio, etapa e adoção para o contrato externo. */
export function toProjectResponse(project: ProjectDetail): ProjectDto {
  const {
    course,
    demand: { partner, ...demand },
    milestones,
    outcomeAdoption,
    stage,
    message,
    endedAt,
    endedBy,
    endReason,
    deliveryConfirmedAt,
    deliveryComment,
    pausedAt,
    ...rest
  } = project;
  return {
    ...rest,
    ...toStageFields({
      stage,
      message,
      endedAt,
      endedBy,
      endReason,
      deliveryConfirmedAt,
      deliveryComment,
      pausedAt,
    }),
    ...(partner.accountDeletedAt && { organizationDeparted: true }),
    course: { ...course, code: course.code ?? '' },
    demand,
    milestones: milestones.map(({ step, ...milestone }) => ({
      ...milestone,
      step: toStep(step),
    })),
    outcomeAdoption: outcomeAdoption ? toAdoption(outcomeAdoption) : null,
  };
}

/**
 * O resultado no histórico público da organização. O comentário dela fica de
 * fora: só a turma lê. Projeto encerrado antigo pode não ter adoção.
 */
export function toHistoryOutcome(project: {
  outcomeAdoption: AdocaoResultado | null;
  deliveryConfirmedAt: Date | null;
}) {
  return {
    outcomeAdoption: project.outcomeAdoption
      ? toAdoption(project.outcomeAdoption)
      : null,
    deliveryConfirmed: Boolean(project.deliveryConfirmedAt),
  };
}
