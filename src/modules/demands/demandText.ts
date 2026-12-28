const TITLE_WORDS = 8;
const TITLE_MAX = 80;
const PROBLEM_MAX = 220;

const cut = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`;

/** As primeiras palavras do que a organização contou, como o site chama o rascunho. */
export function titleFromText(description: string): string {
  const words = description.trim().split(/\s+/);
  const start = words.slice(0, TITLE_WORDS).join(' ');
  return cut(words.length > TITLE_WORDS ? `${start}…` : start, TITLE_MAX);
}

/** A primeira frase do que a organização contou. */
export function problemFromText(description: string): string {
  const [sentence] = description.trim().split(/(?<=[.!?])\s|\n/);
  return cut(sentence.trim(), PROBLEM_MAX);
}
