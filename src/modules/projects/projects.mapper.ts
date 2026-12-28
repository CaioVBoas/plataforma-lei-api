import { AdocaoResultado, Prisma } from '@prisma/client';
import { toStageFields } from './projects.stages';
import { toAdoption, toStep } from './projects.steps';

export const projectInclude = {
  course: true,
  demand: {
    select: { id: true, title: true, partnerId: true, level: true },
  },
  milestones: { orderBy: { id: 'asc' } },
  proposalSections: { orderBy: { order: 'asc' } },
  workloads: { orderBy: { id: 'asc' } },
} satisfies Prisma.ProjectInclude;

export type ProjectDetail = Prisma.ProjectGetPayload<{
  include: typeof projectInclude;
}>;

/** Visão do docente: traduz estágio, etapa e adoção para o contrato externo. */
export function toProjectResponse(project: ProjectDetail) {
  const {
    milestones,
    outcomeAdoption,
    stage,
    message,
    endedAt,
    endedBy,
    endReason,
    deliveryConfirmedAt,
    deliveryComment,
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
    }),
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
