import { Prisma } from '@prisma/client';
import { ProjectDto } from './dto/project.dto';
import { toStageFields } from './projects.stages';
import { toAdoption, toStep } from './projects.steps';

export const projectInclude = {
  course: true,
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
} satisfies Prisma.ProjectInclude;

export type ProjectDetail = Prisma.ProjectGetPayload<{
  include: typeof projectInclude;
}>;

/** Visão do docente: traduz estágio, etapa e adoção para o contrato externo. */
export function toProjectResponse(project: ProjectDetail): ProjectDto {
  const {
    demand: { partner, ...demand },
    milestones,
    outcomeAdoption,
    stage,
    message,
    endedAt,
    endedBy,
    endReason,
    ...rest
  } = project;
  return {
    ...rest,
    ...toStageFields({ stage, message, endedAt, endedBy, endReason }),
    ...(partner.accountDeletedAt && { organizationDeparted: true }),
    demand,
    milestones: milestones.map(({ step, ...milestone }) => ({
      ...milestone,
      step: toStep(step),
    })),
    outcomeAdoption: outcomeAdoption ? toAdoption(outcomeAdoption) : null,
  };
}
