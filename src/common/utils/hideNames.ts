import { replaceLiteral } from '../../modules/triage/literalText';

/** O que fica no lugar do nome da organização. */
export const ORGANIZATION_MARK = '[organização]';
/** O que fica no lugar do nome do ponto focal. */
export const CONTACT_MARK = '[contato]';

export interface HiddenName {
  /** Nome como está gravado. Vazio não troca nada. */
  name: string;
  mark: string;
}

/** Troca cada nome pela sua marca, na ordem da lista, sem diferenciar acento nem caixa. */
export function hideNames(text: string, names: HiddenName[]): string {
  return names.reduce(
    (hidden, { name, mark }) => replaceLiteral(hidden, name, mark),
    text,
  );
}
