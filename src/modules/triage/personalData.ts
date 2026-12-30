import { replaceLiteral } from './literalText';
import { SearchOutput } from './triage.schemas';
import {
  PersonalDataKind,
  TriageAnswers,
  TriageClarification,
} from './triage.types';

type ContactKind = Extract<
  PersonalDataKind,
  'DOCUMENTO' | 'TELEFONE' | 'EMAIL'
>;

const CPF_LENGTH = 11;
const CPF_MODULO = 11;

const always = (): boolean => true;

/** Dígitos verificadores conferem e não são todos iguais. */
function isValidCpf(digits: string): boolean {
  if (new Set(digits).size === 1) return false;
  const verifies = (length: number) => {
    const sum = [...digits.slice(0, length)].reduce(
      (total, digit, index) => total + Number(digit) * (length + 1 - index),
      0,
    );
    const remainder = (sum * 10) % CPF_MODULO;
    return remainder % 10 === Number(digits[length]);
  };
  return [CPF_LENGTH - 2, CPF_LENGTH - 1].every(verifies);
}

type ContactPattern = [ContactKind, RegExp, (match: string) => boolean];

const CONTACT_PATTERNS: ContactPattern[] = [
  ['EMAIL', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, always],
  ['DOCUMENTO', /\b\d{3}\.\d{3}\.\d{3}-?\d{2}\b|\b\d{9}-\d{2}\b/g, always],
  // Exige DDD entre parênteses, DDD com separador ou o 9 do celular, para não pegar "2019-2022"
  [
    'TELEFONE',
    /(?:\+?55\s?)?(?:\(\d{2}\)\s?9?\s?\d{4}|(?<!\d)(?:\d{2}[\s.-]?)?9\s?\d{4}|(?<!\d)\d{2}[\s.-][2-9]\d{3})[\s.-]?\d{4}(?!\d)/g,
    always,
  ],
  // Depois do telefone: um número de 11 dígitos que é telefone já saiu acima
  ['DOCUMENTO', /(?<!\d)\d{11}(?!\d)/g, isValidCpf],
];

const MASKS: Record<ContactKind, string> = {
  EMAIL: '[e-mail removido]',
  DOCUMENTO: '[documento removido]',
  TELEFONE: '[telefone removido]',
};

function maskContacts(text: string, found: Set<PersonalDataKind>): string {
  return CONTACT_PATTERNS.reduce(
    (masked, [kind, pattern, accepts]) =>
      masked.replace(pattern, (match) => {
        if (!accepts(match)) return match;
        found.add(kind);
        return MASKS[kind];
      }),
    text,
  );
}

export function hasContact(text: string): boolean {
  return CONTACT_PATTERNS.some(([, pattern, accepts]) =>
    [...text.matchAll(pattern)].some(([match]) => accepts(match)),
  );
}

const PEOPLE_MASKS: Record<SearchOutput['people'][number]['kind'], string> = {
  NOME: '[nome removido]',
  ENDERECO: '[endereço removido]',
  SAUDE: '[doença de uma pessoa]',
};

/** O que a organização escreveu, na forma que vai à IA. */
export interface OrganizationText {
  answers: TriageAnswers;
  clarifications: TriageClarification[];
}

export interface MaskedText extends OrganizationText {
  /** Achados nas quatro respostas; `clarifications` não conta. */
  found: PersonalDataKind[];
}

/** O mesmo trecho sai de qualquer texto, como o registro da chamada à IA. */
export function replacePeople(
  text: string,
  people: SearchOutput['people'],
): string {
  return people.reduce(
    (part, { kind, excerpt }) =>
      replaceLiteral(part, excerpt, PEOPLE_MASKS[kind]),
    text,
  );
}

/** Tira CPF, telefone e e-mail do texto antes de ele sair da plataforma. */
export function maskContactData(text: OrganizationText): MaskedText {
  const found = new Set<PersonalDataKind>();
  const masked = mapText(text, found, maskContacts);
  return { ...masked, found: [...found] };
}

const NOT_A_NAME =
  /^(?:d[aeo]s?|e|dona|seu|senhora?|sr\.?a?|dra?\.?|prof\.?a?|professora?|tia|tio)$/i;

/** "Dona Zefa" sozinha não identifica; "Zefa Exemplo da Silva", sim. */
function isFullName(excerpt: string): boolean {
  const words = excerpt
    .trim()
    .split(/\s+/)
    .filter((word) => !NOT_A_NAME.test(word));
  const capitalized = words.filter((word) => /^\p{Lu}/u.test(word));
  // Quem escreve tudo em minúsculas não dá essa pista
  return (capitalized.length || words.length) > 1;
}

/**
 * Tira as pessoas que a busca achou; ignora o que não está no texto. O primeiro
 * nome sozinho também sai, mas não conta em `found`.
 */
export function maskPeople(
  text: OrganizationText,
  people: SearchOutput['people'],
): MaskedText {
  const found = new Set<PersonalDataKind>();
  const masked = mapText(text, found, (original, seen) =>
    people.reduce((part, { kind, excerpt }) => {
      const replaced = replaceLiteral(part, excerpt, PEOPLE_MASKS[kind]);
      const identifies = kind !== 'NOME' || isFullName(excerpt);
      if (replaced !== part && identifies) seen.add(kind);
      return replaced;
    }, original),
  );
  return { ...masked, found: [...found] };
}

function mapText(
  { answers, clarifications }: OrganizationText,
  found: Set<PersonalDataKind>,
  mask: (text: string, found: Set<PersonalDataKind>) => string,
): OrganizationText {
  const transform = (part: string) => mask(part, found);
  return {
    answers: {
      today: transform(answers.today),
      affected: transform(answers.affected),
      wouldHelp: transform(answers.wouldHelp),
      canOffer: transform(answers.canOffer),
    },
    clarifications: clarifications.map(({ question, answer }) => ({
      question,
      answer: answer && mask(answer, new Set()),
    })),
  };
}
