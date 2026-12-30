import { normalizeText } from '../../modules/triage/literalText';

/** Procura palavras inteiras, sem diferença de acento, caixa ou pontuação. */
export function includesWords(text: string, words: string): boolean {
  const wanted = normalizeText(words);
  return wanted !== '' && ` ${normalizeText(text)} `.includes(` ${wanted} `);
}
