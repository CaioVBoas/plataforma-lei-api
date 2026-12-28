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
  found: PersonalDataKind[];
}

/** Tira CPF, telefone e e-mail do texto antes de ele sair da plataforma. */
export function maskContactData(text: OrganizationText): MaskedText {
  const found = new Set<PersonalDataKind>();
  const masked = mapText(text, (part) => maskContacts(part, found));
  return { ...masked, found: [...found] };
}

/** Tira as pessoas que a busca achou; ignora o que não está no texto. */
export function maskPeople(
  text: OrganizationText,
  people: SearchOutput['people'],
): MaskedText {
  const found = new Set<PersonalDataKind>();
  const masked = mapText(text, (original) =>
    people.reduce((part, { kind, excerpt }) => {
      const replaced = replaceLiteral(part, excerpt, PEOPLE_MASKS[kind]);
      if (replaced !== part) found.add(kind);
      return replaced;
    }, original),
  );
  return { ...masked, found: [...found] };
}

function mapText(
  { answers, clarifications }: OrganizationText,
  transform: (text: string) => string,
): OrganizationText {
  return {
    answers: {
      today: transform(answers.today),
      affected: transform(answers.affected),
      wouldHelp: transform(answers.wouldHelp),
      canOffer: transform(answers.canOffer),
    },
    clarifications: clarifications.map(({ question, answer }) => ({
      question,
      answer: transform(answer),
    })),
  };
}
