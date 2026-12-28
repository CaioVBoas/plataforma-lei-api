import { NivelCurso } from '@prisma/client';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { SKILL_VOCABULARY, VocabularySkill } from '../skills/skillVocabulary';
import { levelOfPeriod } from './courseLevels';
import { normalizeText } from './literalText';
import { Passage } from './passages';
import { hasContact } from './personalData';
import { DecisionOutput } from './triage.schemas';
import { IndicatedCourse } from './triage.types';

/** O site pede metade das competências: lista longa esconde a demanda. */
const MAX_SKILLS = 5;

export interface CheckContext {
  candidates: Map<string, CatalogCourse>;
  passages: Map<number, Passage>;
  /** Período mais cedo de cada cadeira; ver `earliestPeriods`. */
  periods: Map<string, number>;
}

export interface CheckedDecision {
  courses: IndicatedCourse[];
  skills: VocabularySkill[];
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
  const skills = new Set<VocabularySkill>();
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

    for (const claim of claimed) {
      const skill = findSkill(claim);
      if (skill) skills.add(skill);
      else discarded.push(`competência fora do vocabulário: "${claim}"`);
    }
  }
  return { courses, skills: [...skills].slice(0, MAX_SKILLS) };
}

function findSkill(claim: string): VocabularySkill | undefined {
  const wanted = normalizeText(claim);
  return SKILL_VOCABULARY.find((skill) => normalizeText(skill) === wanted);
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
