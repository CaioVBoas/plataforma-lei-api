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

const CONTACT_PATTERNS: [ContactKind, RegExp][] = [
  ['EMAIL', /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g],
  ['DOCUMENTO', /\b\d{3}\.\d{3}\.\d{3}-?\d{2}\b|\b\d{9}-\d{2}\b/g],
  // Exige DDD entre parênteses ou o 9 do celular, para não pegar "2019-2022"
  [
    'TELEFONE',
    /(?:\+?55\s?)?(?:\(\d{2}\)\s?9?\s?\d{4}|(?<!\d)(?:\d{2}[\s.-]?)?9\s?\d{4})[\s.-]?\d{4}(?!\d)/g,
  ],
];

const MASKS: Record<ContactKind, string> = {
  EMAIL: '[e-mail removido]',
  DOCUMENTO: '[documento removido]',
  TELEFONE: '[telefone removido]',
};

function maskContacts(text: string, found: Set<PersonalDataKind>): string {
  return CONTACT_PATTERNS.reduce(
    (masked, [kind, pattern]) =>
      masked.replace(pattern, () => {
        found.add(kind);
        return MASKS[kind];
      }),
    text,
  );
}

export function hasContact(text: string): boolean {
  return CONTACT_PATTERNS.some(([, pattern]) => text.search(pattern) !== -1);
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
