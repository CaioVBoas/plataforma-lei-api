import {
  EvaluatedCourse,
  hasExpectedMatch,
  summarizeMatches,
  toMatchCourses,
} from '../../../test/ai/matchScoring';
import {
  CATALOG_PATH,
  DEMANDS_PATH,
  EvaluationDemand,
  readJson,
} from '../../../test/ai/renderReview';
import { CatalogEntry } from '../courseCatalog/courseCatalog.import';
import { findSyllabus } from './courseSyllabus';
import { MatchStrength } from './match.types';

const catalog = readJson<CatalogEntry[]>(CATALOG_PATH);
const demands = readJson<EvaluationDemand[]>(DEMANDS_PATH);

describe('avaliação do match', () => {
  it('toda turma avaliada tem o que citar', () => {
    const courses = demands
      .filter(hasExpectedMatch)
      .flatMap((demand) => toMatchCourses(demand, catalog));

    expect(courses.length).toBeGreaterThan(0);
    expect(
      courses.filter(
        ({ name, skills }) =>
          !skills.length && !findSyllabus(catalog, name).length,
      ),
    ).toEqual([]);
  });

  it('conta por força e só dá ponto se a aceitável fica à frente', () => {
    expect(
      summarizeMatches([
        [course(true, 'strong'), course(false, 'good')],
        [course(true, 'good'), course(false, 'good'), course(false, null)],
      ]),
    ).toEqual({
      acceptable: { strong: 1, good: 1, weak: 0, none: 0 },
      wrong: { strong: 0, good: 2, weak: 0, none: 1 },
      bestIsAcceptable: 1,
      demands: 2,
    });
  });

  function course(
    isAcceptable: boolean,
    strength: MatchStrength | null,
  ): EvaluatedCourse {
    return {
      key: 'x',
      isAcceptable,
      match: strength && {
        courseId: 1,
        strength,
        reason: '',
        evidence: { source: 'COMPETENCIA', quote: '' },
      },
    };
  }
});
