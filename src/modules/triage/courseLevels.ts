import { NivelCurso } from '@prisma/client';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { normalizeText } from './literalText';

const LAST_INTRO_PERIOD = 2;
const LAST_INTERMEDIATE_PERIOD = 5;

/**
 * Período mais cedo em que cada cadeira pode ser cursada. O PPC não dá período
 * às eletivas: nelas, conta o período seguinte ao do pré-requisito mais tardio.
 * Fica de fora a eletiva sem pré-requisito que esteja no catálogo.
 */
export function earliestPeriods(courses: CatalogCourse[]): Map<string, number> {
  // Do nome mais longo ao mais curto: "Banco de Dados" não casa dentro de outro
  const byName = courses
    .map((course) => ({ course, name: normalizeText(course.name) }))
    .sort((a, b) => b.name.length - a.name.length);
  const periods = new Map<string, number>();

  const periodOf = (course: CatalogCourse, path: string[]): number | null => {
    const known = periods.get(course.key);
    if (known !== undefined) return known;
    if (path.includes(course.key)) return null;

    const candidates = course.programs
      .map(({ period, prerequisites }) => {
        if (period !== null) return period;
        const required = findCourses(prerequisites ?? '')
          .map((other) => periodOf(other, [...path, course.key]))
          .filter((value) => value !== null);
        return required.length ? Math.max(...required) + 1 : null;
      })
      .filter((value) => value !== null);
    if (!candidates.length) return null;

    const earliest = Math.min(...candidates);
    periods.set(course.key, earliest);
    return earliest;
  };

  const findCourses = (prerequisites: string): CatalogCourse[] => {
    let rest = ` ${normalizeText(prerequisites)} `;
    return byName
      .filter(({ name }) => {
        if (!rest.includes(` ${name} `)) return false;
        rest = rest.replace(` ${name} `, ' | ');
        return true;
      })
      .map(({ course }) => course);
  };

  courses.forEach((course) => periodOf(course, []));
  return periods;
}

export function levelOfPeriod(period: number): NivelCurso {
  if (period <= LAST_INTRO_PERIOD) return 'INICIANTE';
  return period <= LAST_INTERMEDIATE_PERIOD ? 'INTERMEDIARIO' : 'AVANCADO';
}
