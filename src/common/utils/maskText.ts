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
