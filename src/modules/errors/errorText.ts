import { maskText } from '../../common/utils/maskText';

const URL_QUERY = /(\bhttps?:\/\/[^\s?#)]+)[?#][^\s):]*/g;
// Quebra de linha e outros caracteres de controle forjariam linhas no log.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]+/g;

/** Texto de fora numa linha só, sem CPF, telefone, e-mail e query de endereço. */
export function safeText(text: string): string {
  return maskText(text.replace(URL_QUERY, '$1')).replace(CONTROL, ' | ').trim();
}
