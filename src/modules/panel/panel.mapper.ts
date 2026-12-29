import { CampoPainel, EtapaProjeto, Prisma } from '@prisma/client';
import { isRegistered } from '../projects/projects.rules';
import { toProjectSide } from '../projects/projects.stages';
import { PanelDto } from './dto/panel.dto';
import { PanelField, PanelValues, STEP_OF_DATE } from './panel.rules';

/** O painel vai igual para os dois lados: nada interno do docente entra aqui. */
export const panelSelect = {
  stage: true,
  demandId: true,
  demand: { select: { partnerId: true } },
  panelVersion: true,
  scope: true,
  agreedDeliverable: true,
  milestones: { select: { id: true, step: true, dueAt: true, doneAt: true } },
  course: {
    select: { calendar: { select: { startsAt: true, endsAt: true } } },
  },
  panelRequests: { orderBy: { id: 'desc' } },
  panelChanges: { orderBy: { id: 'desc' } },
} satisfies Prisma.ProjectSelect;

export type PanelProject = Prisma.ProjectGetPayload<{
  select: typeof panelSelect;
}>;

export const FIELD_TO_DB: Record<PanelField, CampoPainel> = {
  scope: CampoPainel.ESCOPO,
  deliverables: CampoPainel.ENTREGAVEIS,
  kickoff: CampoPainel.KICKOFF,
  midterm: CampoPainel.PARCIAL,
  final: CampoPainel.FINAL,
};

const FIELD_FROM_DB = Object.fromEntries(
  Object.entries(FIELD_TO_DB).map(([field, campo]) => [campo, field]),
) as Record<CampoPainel, PanelField>;

/** Como no calendário acadêmico, o dia é o da data em UTC. */
export const toDay = (date: Date): string => date.toISOString().slice(0, 10);

export function milestoneOf(project: PanelProject, step: EtapaProjeto) {
  const milestone = project.milestones.find((m) => m.step === step);
  // O aceite cria as seis etapas de uma vez.
  if (!milestone) throw new Error(`Projeto aceito sem a etapa ${step}.`);
  return milestone;
}

export function panelValues(project: PanelProject): PanelValues {
  const dayOf = (step: EtapaProjeto) => toDay(milestoneOf(project, step).dueAt);
  return {
    scope: project.scope ?? '',
    deliverables: project.agreedDeliverable ?? '',
    kickoff: dayOf(STEP_OF_DATE.kickoff),
    midterm: dayOf(STEP_OF_DATE.midterm),
    final: dayOf(STEP_OF_DATE.final),
  };
}

export function toPanelResponse(project: PanelProject): PanelDto {
  const { scope, deliverables, ...calendar } = panelValues(project);
  return {
    version: project.panelVersion,
    editable: !isRegistered(project),
    scope,
    deliverables,
    calendar,
    requests: project.panelRequests.map(
      ({ id, text, createdAt, resolvedAt }) => ({
        id: String(id),
        text,
        createdAt: createdAt.toISOString(),
        ...(resolvedAt && { resolvedAt: resolvedAt.toISOString() }),
      }),
    ),
    history: project.panelChanges.map(
      ({ id, at, side, field, before, after }) => ({
        id: String(id),
        at: at.toISOString(),
        side: toProjectSide(side),
        field: FIELD_FROM_DB[field],
        before,
        after,
      }),
    ),
  };
}
