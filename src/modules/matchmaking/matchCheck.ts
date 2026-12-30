import { includesWords } from '../../common/utils/includesWords';
import { hasMask, linksIn } from '../../common/utils/maskText';
import { demandFitsCourseLevel } from '../projects/projects.rules';
import { SKILL_VOCABULARY } from '../skills/skillVocabulary';
import { normalizeText } from '../triage/literalText';
import { hasContact } from '../triage/personalData';
import { MatchOutput, MAX_REASON_LENGTH } from './match.prompt';
import { CourseMatch, MatchCourse, MatchDemand } from './match.types';

/** Menos que isso pode ser só "de" ou "uso", que está em qualquer ementa. */
const MIN_QUOTE_LENGTH = 8;
const SYLLABUS_WORDS = /\b(?:ementas?|conteudo programatico)\b/;
/** Pontuação solta que sobra no fim da citação. */
const TRAILING_PUNCTUATION = /[\s;,.:]+$/;
/** Pontuação dobrada no motivo, como ";,": fica só a última. */
const DOUBLED_PUNCTUATION = /[;,.:](?:\s*[;,.:])+/g;

export interface CandidateCourse extends MatchCourse {
  /** Vazio quando não há correspondência segura no catálogo. */
  syllabus: string[];
}

type OutputItem = MatchOutput['matches'][number];

/** Confere, sem IA, o que o modelo afirmou. `courses[0]` é a turma número 1. */
export function checkMatches(
  output: MatchOutput,
  demand: MatchDemand,
  courses: CandidateCourse[],
): { matches: CourseMatch[]; discarded: string[] } {
  const matches: CourseMatch[] = [];
  const discarded: string[] = [];

  courses.forEach((course, index) => {
    const items = output.matches
      .filter(({ number }) => number === index + 1)
      .map(tidy);
    const problem =
      items.length === 1
        ? findProblem(items[0], demand, course)
        : `${items.length} respostas`;
    if (problem) {
      discarded.push(`turma ${course.id}: ${problem}`);
      return;
    }
    const [{ quote, reason, strength }] = items;
    const fits = demandFitsCourseLevel(demand.level, course.level);
    matches.push({
      courseId: course.id,
      strength: fits ? strength : 'weak',
      reason,
      evidence: {
        source: isSkill(course, quote) ? 'COMPETENCIA' : 'EMENTA',
        quote,
      },
    });
  });
  return { matches, discarded };
}

function tidy(item: OutputItem): OutputItem {
  return {
    ...item,
    quote: item.quote.trim().replace(TRAILING_PUNCTUATION, ''),
    reason: item.reason
      .trim()
      .replace(DOUBLED_PUNCTUATION, (run) => run.slice(-1)),
  };
}

function findProblem(
  { quote, reason, strength }: OutputItem,
  demand: MatchDemand,
  course: CandidateCourse,
): string | null {
  if (!isSkill(course, quote) && !isInSyllabus(course, quote)) {
    return 'a citação não é da ementa nem das competências';
  }
  if (!includesWords(reason, quote)) return 'o motivo não traz a citação';
  if (reason.length > MAX_REASON_LENGTH) return 'motivo longo demais';
  if (linksIn(reason).length) return 'motivo com endereço de site';
  if (hasContact(reason) || hasMask(reason)) return 'motivo com dado pessoal';
  if (!course.syllabus.length && SYLLABUS_WORDS.test(normalizeText(reason))) {
    return 'o motivo fala de uma ementa que não temos';
  }
  const invented = inventedSkill(reason, demand, course, strength);
  return invented ? `o motivo inventa a competência "${invented}"` : null;
}

function isSkill({ skills }: CandidateCourse, quote: string): boolean {
  const wanted = normalizeText(quote);
  return wanted !== '' && skills.some((name) => normalizeText(name) === wanted);
}

function isInSyllabus({ syllabus }: CandidateCourse, quote: string): boolean {
  return (
    normalizeText(quote).length >= MIN_QUOTE_LENGTH &&
    syllabus.some((passage) => includesWords(passage, quote))
  );
}

/**
 * Uma competência do vocabulário que o motivo cita e que a turma não menciona.
 * Em `weak` o motivo explica o que falta à turma, então a demanda também conta.
 */
function inventedSkill(
  reason: string,
  demand: MatchDemand,
  course: CandidateCourse,
  strength: OutputItem['strength'],
): string | undefined {
  const known = [
    course.name,
    course.description ?? '',
    ...course.skills,
    ...course.syllabus,
    ...(strength === 'weak'
      ? [demand.title, demand.problem, demand.description, ...demand.skills]
      : []),
  ];
  return SKILL_VOCABULARY.find(
    (skill) =>
      includesWords(reason, skill) &&
      !known.some((text) => includesWords(text, skill)),
  );
}
