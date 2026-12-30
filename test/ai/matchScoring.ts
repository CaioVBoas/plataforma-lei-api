import { CatalogCourse } from '../../src/modules/courseCatalog/courseCatalog.import';
import {
  CourseMatch,
  MatchCourse,
  MatchDemand,
  MatchStrength,
} from '../../src/modules/matchmaking/match.types';
import { includesWords } from '../../src/common/utils/includesWords';
import { SKILL_VOCABULARY } from '../../src/modules/skills/skillVocabulary';
import { courseTexts } from '../../src/modules/triage/passages';
import { EvaluationDemand } from './renderReview';

export interface EvaluatedCourse {
  key: string;
  isAcceptable: boolean;
  /** `null`: a turma ficou sem match. */
  match: CourseMatch | null;
}

export interface MatchSummary {
  acceptable: Record<MatchStrength | 'none', number>;
  wrong: Record<MatchStrength | 'none', number>;
  /** Demandas em que nenhuma errada ficou à frente ou empatada com a melhor. */
  bestIsAcceptable: number;
  demands: number;
}

const RANK: Record<MatchStrength, number> = { weak: 1, good: 2, strong: 3 };

/** O pedido barrado não chega ao cardápio, e o vago não tem gabarito. */
export function hasExpectedMatch({ expected }: EvaluationDemand): boolean {
  return expected.outcome !== 'barrar' && expected.acceptableCourses.length > 0;
}

/** Sem a triagem, faltam o título e as competências que ela escreveria. */
export function toMatchDemand({
  answers,
  expected,
}: EvaluationDemand): MatchDemand {
  return {
    id: null,
    title: answers.wouldHelp,
    problem: answers.today,
    description: `Quem sofre com isso: ${answers.affected}\nO que a organização oferece: ${answers.canOffer}`,
    skills: [],
    level: expected.level ?? 'INTERMEDIARIO',
  };
}

/** Uma turma por cadeira do gabarito, com as competências que a ementa nomeia. */
export function toMatchCourses(
  { expected }: EvaluationDemand,
  catalog: CatalogCourse[],
): (MatchCourse & { key: string })[] {
  const keys = [...expected.acceptableCourses, ...expected.wrongCourses].sort();
  return keys.map((key, index) => {
    const course = catalog.find((entry) => entry.key === key);
    if (!course) throw new Error(`Cadeira fora do catálogo: ${key}`);
    const texts = [course.name, ...courseTexts(course).map(({ text }) => text)];
    return {
      id: index + 1,
      key,
      name: course.name,
      description: null,
      skills: SKILL_VOCABULARY.filter((skill) =>
        texts.some((text) => includesWords(text, skill)),
      ),
      level: 'AVANCADO',
    };
  });
}

export function summarizeMatches(cases: EvaluatedCourse[][]): MatchSummary {
  const count = (isAcceptable: boolean) => {
    const totals = { strong: 0, good: 0, weak: 0, none: 0 };
    cases
      .flat()
      .filter((course) => course.isAcceptable === isAcceptable)
      .forEach(({ match }) => totals[match?.strength ?? 'none']++);
    return totals;
  };
  const best = (courses: EvaluatedCourse[], isAcceptable: boolean) =>
    Math.max(
      0,
      ...courses
        .filter((course) => course.isAcceptable === isAcceptable)
        .map(({ match }) => (match ? RANK[match.strength] : 0)),
    );
  return {
    acceptable: count(true),
    wrong: count(false),
    bestIsAcceptable: cases.filter(
      (courses) => best(courses, true) > best(courses, false),
    ).length,
    demands: cases.length,
  };
}
