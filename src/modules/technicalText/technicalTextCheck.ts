import { includesWords } from '../../common/utils/includesWords';
import { CONTACT_MARK, ORGANIZATION_MARK } from '../../common/utils/hideNames';
import { hasMask, linksIn, maskText } from '../../common/utils/maskText';
import { normalizeText } from '../triage/literalText';
import { hasContact } from '../triage/personalData';
import { TechnicalTextOutput } from './technicalText.prompt';

/** As marcas de nome que a própria versão pode repetir: voltam a ser nomes depois da conferência. */
const OWN_MARKS = [ORGANIZATION_MARK, CONTACT_MARK];

const NUMBER = /\d+(?:[.,]\d+)*/g;
// "um" e "uma" ficam de fora: quase sempre são artigo
const NUMBER_WORD =
  /\b(?:dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzent[oa]s|mil|milhao|milhoes|duzias?|dezenas?|centenas?|milhares)\b/g;
const NEGATIONS = [
  'não',
  'nunca',
  'sem',
  'nem',
  'nenhum',
  'nenhuma',
  'ninguém',
];
/** Equivalentes técnicos: "sem conexão" pode virar "ausência de conexão". */
const NEGATION_EQUIVALENTS = [
  'ausência',
  'ausente',
  'inexistente',
  'falta',
  'indisponível',
];
const DOUBTS = ['acho', 'talvez', 'às vezes', 'só quando', 'nem sempre'];
const NAME_CONNECTIVES = new Set([
  'da',
  'de',
  'do',
  'das',
  'dos',
  'e',
  'dona',
  'seu',
  'senhor',
  'senhora',
]);
const ACRONYM = /^\p{Lu}{2,}$/u;
/** Nome próprio no meio da frase, ou com maiúscula no meio da palavra. */
const PROPER_NAME =
  /(?<=[\p{L}\p{N},;:()"'–-]\s*)(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]*|(?<![\p{L}\p{N}])\p{L}+\p{Lu}[\p{L}\p{N}]*/gu;

/** `null` quando a versão não mudaria nada de fato para o docente. */
export function usefulText(
  { terms, technicalText, people }: TechnicalTextOutput,
  answer: string,
): string | null {
  if (!technicalText || !terms.length) return null;
  // Doença de alguém nunca vai à versão: o docente lê só a resposta original
  if (people.some(({ kind }) => kind === 'SAUDE')) return null;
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
    ...(hasAny(source, NEGATIONS) &&
    !hasAny(text, [...NEGATIONS, ...NEGATION_EQUIVALENTS])
      ? ['a resposta nega algo e a versão não']
      : []),
    ...(hasAny(source, DOUBTS) && !hasAny(text, DOUBTS)
      ? ['a resposta tem dúvida ou restrição e a versão não']
      : []),
    ...terms
      .filter(({ plain }) => !includesWords(source, plain))
      .map(({ plain }) => `"${plain}" não está na resposta`),
    ...terms
      .filter(({ technical }) => !includesWords(text, technical))
      .map(({ technical }) => `"${technical}" não está na versão`),
    ...linksIn(text)
      .filter((link) => !isInAnswer(link, source))
      .map((link) => `link sem origem: ${link}`),
    ...missingFrom(numbersOf(source), numbersOf(text)).map(
      (number) => `número sem origem: ${number}`,
    ),
    ...OWN_MARKS.filter(
      (mark) => text.includes(mark) && !source.includes(mark),
    ).map((mark) => `marca sem origem: ${mark}`),
    ...personWords(output.people)
      .filter((word) => includesWords(text, word))
      .map((word) => `palavra de nome de pessoa: ${word}`),
    ...properNames(text)
      .filter((name) => !includesWords(source, name))
      .filter(
        (name) =>
          !ACRONYM.test(name) ||
          !terms.some(({ technical }) => includesWords(technical, name)),
      )
      .map((name) => `nome sem origem: ${name}`),
    ...(hasContact(text) ||
    hasMask(withoutOwnMarks(text)) ||
    maskText(text, output.people) !== text
      ? ['versão com dado pessoal']
      : []),
  ];
}

/** Endereço com `http`, `https` ou `www.` nunca vale; domínio vale se a resposta o traz. */
function isInAnswer(link: string, answer: string): boolean {
  if (/^(?:https?:\/\/|www\.)/i.test(link)) return false;
  return answer.toLowerCase().includes(link.toLowerCase());
}

/** Tira as marcas da própria versão, para o resto contar como antes. */
function withoutOwnMarks(text: string): string {
  return OWN_MARKS.reduce((rest, mark) => rest.replaceAll(mark, ' '), text);
}

function hasAny(text: string, words: string[]): boolean {
  return words.some((word) => includesWords(text, word));
}

/** Só os da lista de números por extenso acima ganham algarismo. */
const WORD_NUMBERS: Record<string, string> = {
  dois: '2',
  duas: '2',
  tres: '3',
  quatro: '4',
  cinco: '5',
  seis: '6',
  sete: '7',
  oito: '8',
  nove: '9',
  dez: '10',
  onze: '11',
  doze: '12',
  quinze: '15',
  vinte: '20',
  trinta: '30',
  quarenta: '40',
  cinquenta: '50',
  sessenta: '60',
  setenta: '70',
  oitenta: '80',
  noventa: '90',
  cem: '100',
};

function numbersOf(text: string): string[] {
  return [
    ...(text.match(NUMBER) ?? []).map(numberValue),
    ...(normalizeText(text).match(NUMBER_WORD) ?? []).map(
      (word) => WORD_NUMBERS[word] ?? word,
    ),
  ];
}

/** Só some o ponto de milhar (ponto seguido de três dígitos e fim do número). */
function numberValue(number: string): string {
  return number.replace(/\.(?=\d{3}(?!\d))/g, '');
}

function missingFrom(source: string[], values: string[]): string[] {
  return values.filter((value) => !source.includes(value));
}

/** Cada palavra de um nome encontrado, sem conectivos e tratamentos. */
function personWords(people: TechnicalTextOutput['people']): string[] {
  return people
    .filter(({ kind }) => kind === 'NOME')
    .flatMap(({ excerpt }) => excerpt.split(/\s+/))
    .filter((word) => word && !NAME_CONNECTIVES.has(normalizeText(word)));
}

function properNames(text: string): string[] {
  return text.match(PROPER_NAME) ?? [];
}
