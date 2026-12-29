import { includesWords } from '../../common/utils/includesWords';
import { hasMask, maskText } from '../../common/utils/maskText';
import { normalizeText } from '../triage/literalText';
import { hasContact } from '../triage/personalData';
import { TechnicalTextOutput } from './technicalText.prompt';

const NUMBER = /\d+(?:[.,]\d+)*/g;
// "um" e "uma" ficam de fora: quase sempre são artigo
const NUMBER_WORD =
  /\b(?:dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzent[oa]s|mil|milhao|milhoes|duzias?|dezenas?|centenas?|milhares)\b/g;
const ACRONYM = /^\p{Lu}{2,}$/u;
/** Nome próprio no meio da frase, ou com maiúscula no meio da palavra. */
const PROPER_NAME =
  /(?<=[\p{L}\p{N},;:()"'–-]\s*)(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]*|(?<![\p{L}\p{N}])\p{L}+\p{Lu}[\p{L}\p{N}]*/gu;

/** `null` quando a versão não mudaria nada de fato para o docente. */
export function usefulText(
  { terms, technicalText }: TechnicalTextOutput,
  answer: string,
): string | null {
  if (!technicalText || !terms.length) return null;
  return normalizeText(technicalText) === normalizeText(answer)
    ? null
    : technicalText;
}

/**
 * O que impede de mostrar a versão, conferido sem IA contra a resposta. Pega
 * número, nome e termo sem origem; não percebe um sentido trocado.
 */
export function findProblems(
  output: TechnicalTextOutput,
  answer: string,
): string[] {
  const text = usefulText(output, answer);
  if (text === null) return [];
  const source = maskText(answer, output.people);
  const { terms } = output;

  return [
    ...terms
      .filter(({ plain }) => !includesWords(source, plain))
      .map(({ plain }) => `"${plain}" não está na resposta`),
    ...terms
      .filter(({ technical }) => !includesWords(text, technical))
      .map(({ technical }) => `"${technical}" não está na versão`),
    ...missingFrom(numbersOf(source), numbersOf(text)).map(
      (number) => `número sem origem: ${number}`,
    ),
    ...properNames(text)
      .filter((name) => !includesWords(source, name))
      .filter(
        (name) =>
          !ACRONYM.test(name) ||
          !terms.some(({ technical }) => includesWords(technical, name)),
      )
      .map((name) => `nome sem origem: ${name}`),
    ...(hasContact(text) ||
    hasMask(text) ||
    maskText(text, output.people) !== text
      ? ['versão com dado pessoal']
      : []),
  ];
}

function numbersOf(text: string): string[] {
  return [
    ...(text.match(NUMBER) ?? []).map((number) => number.replace(/[.,]/g, '')),
    ...(normalizeText(text).match(NUMBER_WORD) ?? []),
  ];
}

function missingFrom(source: string[], values: string[]): string[] {
  return values.filter((value) => !source.includes(value));
}

function properNames(text: string): string[] {
  return text.match(PROPER_NAME) ?? [];
}
