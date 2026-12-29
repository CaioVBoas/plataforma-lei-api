import { maskContactData, maskPeople } from '../../modules/triage/personalData';
import { SearchOutput } from '../../modules/triage/triage.schemas';

export type FoundPerson = SearchOutput['people'][number];

/** As regras da triagem num texto solto: sem CPF, telefone, e-mail e pessoas. */
export function maskText(text: string, people: FoundPerson[] = []): string {
  const contacts = maskContactData({
    answers: { today: text, affected: '', wouldHelp: '', canOffer: '' },
    clarifications: [],
  });
  return maskPeople(contacts, people).answers.today;
}

/** As marcas que ficam no lugar do dado não podem ir para a tela. */
export function hasMask(text: string): boolean {
  return /\[[^\]]*\]/.test(text);
}

const LINK =
  /\b(?:https?:\/\/|www\.)\S*|\b[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}\b/gi;

/** Endereços de site e domínios, como `exemplo.org` ou `https://exemplo.org`. */
export function linksIn(text: string): string[] {
  return text.match(LINK) ?? [];
}
