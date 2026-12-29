// Só palavras que não existem sem acento: "esta" e "pratica" ficam de fora
const UNACCENTED =
  /(?<!\p{L})(?:nao|voces?|tambem|ja|sao|entao|atraves|apos|areas?|agua|saude|informatica|familias?|criancas?|horarios?|usuarios?|voluntari[oa]s?|necessari[oa]s?|diari[oa]s?|publicos?|proxim[oa]s?|ultim[oa]s?|unic[oa]s?|tecnic[oa]s?|medic[oa]s?|numeros?|servicos?|enderecos?|possivel|dificil|facil|nivel|movel|tres|maes?|\p{L}+(?:cao|coes))(?!\p{L})/iu;

/** O que o prompt pede para não dizer à organização. */
const INTERNAL_TERM =
  /(?<!\p{L})(?:semestres?|(?:in)?vi[aá]ve(?:l|is)|(?:in)?viabilidade|escopo)(?!\p{L})/iu;

export function lacksAccents(text: string): boolean {
  return UNACCENTED.test(text);
}

/**
 * O termo só incomoda quando é nosso: uma escola que fala do semestre dela
 * pode ler "semestre" na resposta.
 */
export function usesInternalTerm(text: string, organizationText: string) {
  const term = INTERNAL_TERM.exec(text)?.[0].toLowerCase();
  return term !== undefined && !organizationText.toLowerCase().includes(term);
}

/** Tira as frases com termo nosso. Pode sobrar texto vazio. */
export function dropInternalSentences(
  text: string,
  organizationText: string,
): string {
  return text
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !usesInternalTerm(sentence, organizationText))
    .join(' ');
}
