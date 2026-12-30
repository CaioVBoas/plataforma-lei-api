import { ClarificationDto } from './types';

/** Perguntas da triagem que a organização respondeu, na ordem em que vieram. */
export const CLARIFICATIONS = {
  where: { answer: { not: null } },
  select: { question: true, answer: true },
  orderBy: { id: 'asc' as const },
};

export function toClarifications(
  rows: { question: string; answer: string | null }[] = [],
): ClarificationDto[] {
  return rows.flatMap(({ question, answer }) =>
    answer === null ? [] : [{ question, answer }],
  );
}
