interface IndexedText {
  text: string;
  /** Posição, no original, de cada caractere de `text`. */
  positions: number[];
}

/** Ignora acento, caixa, pontuação e quebra de linha, sem perder a posição. */
function indexText(original: string): IndexedText {
  let text = ' ';
  const positions = [0];
  for (let position = 0; position < original.length; position++) {
    const plain = original[position]
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase();
    const isWord = /^[\p{L}\p{N}]+$/u.test(plain);
    // Um acento solto (texto decomposto) não separa a palavra
    if (!plain) continue;
    if (!isWord && text.endsWith(' ')) continue;
    for (const char of isWord ? plain : ' ') {
      text += char;
      positions.push(position);
    }
  }
  if (!text.endsWith(' ')) {
    text += ' ';
    positions.push(original.length);
  }
  return { text, positions };
}

export function normalizeText(text: string): string {
  return indexText(text).text.trim();
}

/**
 * Procura `quote` em `source`, palavra por palavra, e devolve o trecho como
 * está em `source`, ou `null`.
 */
export function findLiteral(source: string, quote: string): string | null {
  const range = locate(source, quote);
  return range && source.slice(...range).replace(/\s+/g, ' ');
}

/** Troca todas as ocorrências de `quote`, com a mesma tolerância. */
export function replaceLiteral(
  source: string,
  quote: string,
  replacement: string,
): string {
  const range = locate(source, quote);
  if (!range) return source;
  const [start, end] = range;
  return `${source.slice(0, start)}${replacement}${replaceLiteral(source.slice(end), quote, replacement)}`;
}

function locate(source: string, quote: string): [number, number] | null {
  const wanted = normalizeText(quote);
  if (!wanted) return null;
  const indexed = indexText(source);
  const start = indexed.text.indexOf(` ${wanted} `);
  if (start === -1) return null;
  const first = indexed.positions[start + 1];
  const last = indexed.positions[start + wanted.length];
  return [first, last + 1];
}
