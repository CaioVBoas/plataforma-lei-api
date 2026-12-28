import { EtapaProjeto } from '@prisma/client';

export const PANEL_FIELDS = [
  'scope',
  'deliverables',
  'kickoff',
  'midterm',
  'final',
] as const;
export type PanelField = (typeof PANEL_FIELDS)[number];

export type PanelDate = 'kickoff' | 'midterm' | 'final';

export const STEP_OF_DATE = {
  kickoff: EtapaProjeto.KICKOFF,
  midterm: EtapaProjeto.PARCIAL,
  final: EtapaProjeto.FINAL,
} satisfies Record<PanelDate, EtapaProjeto>;

export const isPanelDate = (field: PanelField): field is PanelDate =>
  field in STEP_OF_DATE;

/** Texto como está no banco; datas em `YYYY-MM-DD`. */
export type PanelValues = Record<PanelField, string>;

export interface FieldChange {
  field: PanelField;
  before: string;
  after: string;
}

/** Só os campos enviados cujo valor é mesmo outro. */
export function changedFields(
  current: PanelValues,
  incoming: Partial<PanelValues>,
): FieldChange[] {
  return PANEL_FIELDS.flatMap((field) => {
    const before = current[field];
    const after = incoming[field]?.trim() ?? before;
    return after === before.trim() ? [] : [{ field, before, after }];
  });
}

/**
 * Motivo para recusar as datas, ou `null`. Só cobra as datas alteradas: uma
 * data antiga fora de ordem não impede mexer nas outras.
 */
export function calendarProblem(
  dates: Record<PanelDate, string>,
  semester: { start: string; end: string },
  changed: PanelDate[],
): string | null {
  const { kickoff, midterm, final } = dates;
  const outsideSemester = changed.some(
    (date) => dates[date] < semester.start || dates[date] > semester.end,
  );
  if (outsideSemester) return 'As datas precisam ficar dentro do semestre.';

  const isChanged = (...pair: PanelDate[]) =>
    pair.some((date) => changed.includes(date));
  if (isChanged('kickoff', 'midterm') && midterm < kickoff) {
    return 'A entrega parcial não pode vir antes do início dos trabalhos.';
  }
  if (isChanged('midterm', 'final') && final < midterm) {
    return 'A entrega final não pode vir antes da parcial.';
  }
  return null;
}
