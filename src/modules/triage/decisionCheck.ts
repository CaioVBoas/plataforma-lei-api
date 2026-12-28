import { NivelCurso } from '@prisma/client';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { levelOfPeriod } from './courseLevels';
import { findLiteral, normalizeText } from './literalText';
import { courseTexts, Passage } from './passages';
import { hasContact } from './personalData';
import { DecisionOutput } from './triage.schemas';
import { IndicatedCourse } from './triage.types';

const MAX_SKILL_WORDS = 6;
const MAX_SKILLS = 8;

export interface CheckContext {
  candidates: Map<string, CatalogCourse>;
  passages: Map<number, Passage>;
  /** Período mais cedo de cada cadeira; ver `earliestPeriods`. */
  periods: Map<string, number>;
}

export interface CheckedDecision {
  courses: IndicatedCourse[];
  skills: string[];
  /** `null` quando nenhuma cadeira indicada tem período conhecido. */
  level: NivelCurso | null;
  /** O que foi descartado, item a item. */
  discarded: string[];
  /** O que impede de usar a resposta. Com algum, vale tentar de novo. */
  problems: string[];
}

/** Confere, sem IA, o que o modelo afirmou contra o catálogo. */
export function checkDecision(
  output: DecisionOutput,
  context: CheckContext,
): CheckedDecision {
  const discarded: string[] = [];
  const { courses, skills } = checkCourses(output, context, discarded);
  const checked = {
    courses,
    skills,
    level: levelOf(courses, context.periods),
    discarded,
  };
  return {
    ...checked,
    problems: [
      ...missingFields(output, checked),
      ...(visibleTexts(output).some(hasContact)
        ? ['texto com telefone, documento ou e-mail']
        : []),
    ],
  };
}

function checkCourses(
  output: DecisionOutput,
  { candidates, passages }: CheckContext,
  discarded: string[],
) {
  const courses: IndicatedCourse[] = [];
  const skills = new Map<string, string>();
  if (output.decision === 'BARRAR') return { courses, skills: [] };

  for (const { key, reason, passage: id, skills: claimed } of output.courses) {
    const course = candidates.get(key);
    if (!course || courses.some((other) => other.key === key)) {
      discarded.push(`cadeira ${key}: repetida ou fora das candidatas`);
      continue;
    }
    const passage = passages.get(id);
    if (passage?.courseKey !== key) {
      discarded.push(`cadeira ${key}: trecho ${id} não é dela`);
      continue;
    }
    courses.push({ key, name: course.name, reason, excerpt: passage.text });

    for (const skill of claimed) {
      const term = findSkill(course, skill);
      if (term) skills.set(normalizeText(term), term);
      else discarded.push(`competência fora de ${key}: "${skill}"`);
    }
  }
  return { courses, skills: [...skills.values()].slice(0, MAX_SKILLS) };
}

function findSkill(course: CatalogCourse, skill: string): string | null {
  if (normalizeText(skill).split(' ').length > MAX_SKILL_WORDS) return null;
  const literal = courseTexts(course)
    .map(({ text }) => findLiteral(text, skill))
    .find((found) => found !== null);
  if (!literal) return null;
  // "Componentes gráficos (Widgets" perde o parêntese aberto
  const term = literal.includes(')') ? literal : literal.replace(/\s*\(/, ', ');
  const cased =
    term === term.toUpperCase() && term.includes(' ')
      ? term.toLowerCase()
      : term;
  return cased.charAt(0).toUpperCase() + cased.slice(1);
}

/**
 * A altura vem do período do meio entre as cadeiras indicadas: não muda com a
 * ordem em que o modelo as pôs nem com uma cadeira de fim de curso isolada.
 */
function levelOf(
  courses: IndicatedCourse[],
  periods: Map<string, number>,
): NivelCurso | null {
  const known = courses
    .map(({ key }) => periods.get(key))
    .filter((period) => period !== undefined)
    .sort((a, b) => a - b);
  if (!known.length) return null;
  return levelOfPeriod(known[Math.floor((known.length - 1) / 2)]);
}

function missingFields(
  output: DecisionOutput,
  checked: Pick<CheckedDecision, 'courses' | 'skills' | 'level'>,
): string[] {
  const missing = (isMissing: boolean, problem: string) =>
    isMissing ? [problem] : [];
  switch (output.decision) {
    case 'BARRAR':
      return missing(!output.blockKind, 'BARRAR sem blockKind');
    case 'PERGUNTAR':
      return missing(!output.question, 'PERGUNTAR sem question');
    case 'PUBLICAR':
      return [
        ...missing(!output.title || !output.headline, 'sem title ou headline'),
        ...missing(!output.scopeFit, 'sem scopeFit'),
        ...missing(
          output.scopeFit === 'APERTADO_EXIGE_RECORTE' && !output.scopeCut,
          'recorte sem scopeCut',
        ),
        ...missing(!checked.courses.length, 'nenhuma cadeira conferida'),
        ...missing(!checked.skills.length, 'nenhuma competência conferida'),
        ...missing(!checked.level, 'nenhuma cadeira com período conhecido'),
      ];
  }
}

/** O que a organização ou o docente vai ler. */
function visibleTexts(output: DecisionOutput): string[] {
  return [
    output.reason,
    output.title,
    output.headline,
    output.scopeCut,
    output.gap,
    output.question?.text,
    output.question?.exampleAnswer,
    ...output.risks,
    ...output.constraints,
    ...output.courses.map(({ reason }) => reason),
  ].filter((text) => typeof text === 'string');
}
