import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';

export interface CalendarDates {
  linkDeadline: Date;
  midtermAt: Date;
  finalAt: Date;
  endsAt: Date;
}

export type OptionalCalendarDates = {
  [K in keyof CalendarDates]: Date | null;
};

/**
 * Datas que valem para a turma: a dela ou, sem ela, a do calendário do
 * semestre. `null` quando falta alguma.
 */
export function effectiveDates(
  course: OptionalCalendarDates,
  calendar: OptionalCalendarDates | null,
): CalendarDates | null {
  const linkDeadline = course.linkDeadline ?? calendar?.linkDeadline;
  const midtermAt = course.midtermAt ?? calendar?.midtermAt;
  const finalAt = course.finalAt ?? calendar?.finalAt;
  const endsAt = course.endsAt ?? calendar?.endsAt;
  return linkDeadline && midtermAt && finalAt && endsAt
    ? { linkDeadline, midtermAt, finalAt, endsAt }
    : null;
}

export function requireCourseDates(
  course: OptionalCalendarDates,
  calendar: OptionalCalendarDates | null,
): CalendarDates {
  const dates = effectiveDates(course, calendar);
  if (!dates) {
    throw new BusinessRuleException(
      'As datas desta turma ainda não foram preenchidas. Quem leciona precisa informá-las na turma.',
    );
  }
  return dates;
}
