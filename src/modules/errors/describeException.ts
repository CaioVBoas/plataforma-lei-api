import { HttpException } from '@nestjs/common';
import { safeText } from './errorText';

const MAX_MESSAGE = 200;
const MAX_FRAMES = 15;
/** Só linhas de pilha do Node: uma linha da mensagem que comece com "at" fica de fora. */
const FRAME = /^\s+at .*(?::\d+:\d+\)?|\(<anonymous>\)|\(native\))$/;
/**
 * Erros de programação e os textos da própria API. Os demais (banco, e-mail,
 * bibliotecas) podem repetir na mensagem o dado que alguém enviou.
 */
const SPEAKING = new Set([Error, TypeError, RangeError, ReferenceError]);

/** Nome, código, mensagem (quando é segura) e pilha, numa linha. */
export function describeException(exception: unknown): string {
  if (!(exception instanceof Error))
    return `valor lançado: ${typeof exception}`;
  const { code, responseCode } = exception as {
    code?: unknown;
    responseCode?: unknown;
  };
  const name = exception.constructor.name || exception.name;
  const head = [name];
  if (typeof code === 'string' || typeof code === 'number') {
    head.push(`código ${safeText(String(code))}`);
  }
  if (typeof responseCode === 'number') head.push(`resposta ${responseCode}`);

  const speaks =
    exception instanceof HttpException ||
    (head.length === 1 &&
      SPEAKING.has(exception.constructor as ErrorConstructor));
  const message = speaks
    ? safeText(exception.message).slice(0, MAX_MESSAGE)
    : '';
  // A mensagem sai da pilha antes do filtro, mesmo com várias linhas.
  const frames = (exception.stack ?? '')
    .replace(exception.message, '')
    .split('\n')
    .filter((line) => FRAME.test(line))
    .slice(0, MAX_FRAMES)
    .map((line) => line.trim());

  return [
    message ? `${head.join(', ')}: ${message}` : head.join(', '),
    ...frames,
  ].join(' | ');
}
