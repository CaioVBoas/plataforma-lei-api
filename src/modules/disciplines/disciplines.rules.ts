import { NivelCurso } from '@prisma/client';
import { CatalogProgram } from '../courseCatalog/courseCatalog.import';

const LAST_INTRO_PERIOD = 3;
const LAST_INTERMEDIATE_PERIOD = 6;

/** Vale o período mais cedo entre os cursos; sem período, intermediário. */
export function levelOfCatalogCourse(programs: CatalogProgram[]): NivelCurso {
  const periods = programs.flatMap(({ period }) => period ?? []);
  if (!periods.length) return NivelCurso.INTERMEDIARIO;
  const earliest = Math.min(...periods);
  if (earliest <= LAST_INTRO_PERIOD) return NivelCurso.INICIANTE;
  if (earliest <= LAST_INTERMEDIATE_PERIOD) return NivelCurso.INTERMEDIARIO;
  return NivelCurso.AVANCADO;
}

/** As datas da turma, em `AAAA-MM-DD`. */
export interface CourseDays {
  linkDeadline: string;
  midtermAt: string;
  finalAt: string;
  endsAt: string;
}

const toBrazilian = (day: string) => day.split('-').reverse().join('/');

const oneYearAfter = (day: string) =>
  `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`;

/**
 * Motivo para recusar as datas, ou `null`. `today` só vem quando o prazo do
 * SIGAA está sendo definido.
 */
export function courseDatesProblem(
  { linkDeadline, midtermAt, finalAt, endsAt }: CourseDays,
  startsAt: string,
  today: string | null,
): string | null {
  if (linkDeadline < startsAt) {
    return `O prazo do SIGAA não pode vir antes do início do semestre (${toBrazilian(startsAt)}).`;
  }
  if (midtermAt < linkDeadline) {
    return 'A entrega parcial não pode vir antes do prazo do SIGAA.';
  }
  if (finalAt < midtermAt) {
    return 'A entrega final não pode vir antes da parcial.';
  }
  if (endsAt < finalAt) {
    return 'O fim do semestre não pode vir antes da entrega final.';
  }
  if (endsAt > oneYearAfter(startsAt)) {
    return 'O fim do semestre não pode passar de um ano depois do início do semestre.';
  }
  if (today && linkDeadline < today) {
    return 'O prazo do SIGAA não pode ser antes de hoje.';
  }
  return null;
}
