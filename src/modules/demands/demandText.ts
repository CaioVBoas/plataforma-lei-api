const TITLE_WORDS = 8;
const TITLE_MAX = 80;
const PROBLEM_MIN_WORDS = 4;
const PROBLEM_MAX = 220;

function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const lastSpace = text.slice(0, limit).lastIndexOf(' ');
  return `${text.slice(0, lastSpace > 0 ? lastSpace : limit - 1)}…`;
}

/** As primeiras palavras do que a organização contou, como o site chama o rascunho. */
export function titleFromText(description: string): string {
  const words = description.trim().split(/\s+/);
  const start = words.slice(0, TITLE_WORDS).join(' ');
  return cut(words.length > TITLE_WORDS ? `${start}…` : start, TITLE_MAX);
}

/**
 * A primeira frase do que a organização contou. Começo curto demais, como
 * "1.", "Oi!" ou "O Dr.", segue até a frase ter sentido.
 */
export function problemFromText(description: string): string {
  const words: string[] = [];
  for (const sentence of description.trim().split(/(?<=[.!?])\s+|\n+/)) {
    words.push(...sentence.split(/\s+/).filter(Boolean));
    if (words.length >= PROBLEM_MIN_WORDS) break;
  }
  return cut(words.join(' '), PROBLEM_MAX);
}
