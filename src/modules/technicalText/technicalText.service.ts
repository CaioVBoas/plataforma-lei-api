import { Injectable } from '@nestjs/common';
import {
  CONTACT_MARK,
  HiddenName,
  hideNames,
  ORGANIZATION_MARK,
} from '../../common/utils/hideNames';
import { FoundPerson, maskText } from '../../common/utils/maskText';
import { replacePeople } from '../triage/personalData';
import { AiFailure, AiService } from '../ai/ai.service';
import {
  TECHNICAL_TEXT_PROMPT,
  TECHNICAL_TEXT_PROMPT_VERSION,
  technicalTextSchema,
} from './technicalText.prompt';
import { findProblems, usefulText } from './technicalTextCheck';

/** Como a organização aparece no banco. */
export interface PartnerNames {
  name: string;
  focalName: string | null;
}

export interface TechnicalTextRequest {
  demandId: number | null;
  question: string;
  /** A resposta da organização. */
  answer: string;
  /**
   * Nome da organização e do ponto focal: saem antes da IA e voltam só ao texto
   * que o docente lê. Sem ele (a avaliação), nada é ocultado.
   */
  partner?: PartnerNames;
  /** Perguntado antes de cada tentativa, como em `AiService.run`. */
  isStillWanted?: () => Promise<boolean>;
}

export type TechnicalTextResult =
  | {
      ok: true;
      /** `null` quando não há o que traduzir. */
      technicalText: string | null;
      /**
       * Pessoas citadas na resposta, de todas as tentativas e sem repetir. Já
       * saíram do que ficou gravado em `AiRun`.
       */
      people: FoundPerson[];
      runId: number;
      runIds: number[];
    }
  | (AiFailure & { people: FoundPerson[] });

@Injectable()
export class TechnicalTextService {
  constructor(private readonly ai: AiService) {}

  /** Só escreve a versão: não lê nem grava a pergunta. */
  async translate({
    demandId,
    question,
    answer,
    partner,
    isStillWanted,
  }: TechnicalTextRequest): Promise<TechnicalTextResult> {
    const names = partner ? namesToHide(partner) : [];
    const sent = {
      question: maskText(hideNames(question, names)),
      answer: maskText(hideNames(answer, names)),
    };
    const seen: FoundPerson[] = [];
    const result = await this.ai.run({
      kind: 'TRADUCAO',
      demandId,
      isStillWanted,
      prompt: {
        version: TECHNICAL_TEXT_PROMPT_VERSION,
        system: TECHNICAL_TEXT_PROMPT,
      },
      input: sent,
      schema: technicalTextSchema.superRefine((output, issues) => {
        seen.push(...output.people);
        for (const message of findProblems(output, sent.answer)) {
          issues.addIssue({ code: 'custom', message });
        }
      }),
    });
    const people = uniquePeople(seen).filter(
      (person) => maskText(sent.answer, [person]) !== sent.answer,
    );
    // Só se sabe das pessoas depois da chamada, que já as gravou. Com demanda,
    // vale para as tentativas de todas as perguntas dela, não só desta chamada.
    if (people.length && (demandId !== null || result.runIds.length)) {
      await this.ai.redactRuns(
        demandId === null
          ? { id: { in: result.runIds } }
          : { demandId, kind: 'TRADUCAO' },
        (text) => replacePeople(text, people),
      );
    }
    if (!result.ok) return { ...result, people };

    const technicalText = usefulText(result.data, sent.answer);
    return {
      ok: true,
      technicalText:
        technicalText === null ? null : restoreNames(technicalText, partner),
      people,
      runId: result.runId,
      runIds: result.runIds,
    };
  }
}

/** Nome mais comprido primeiro: "Escola Ana Lima" não pode perder o pedaço para o ponto focal. */
function namesToHide(partner: PartnerNames): HiddenName[] {
  return [
    { name: partner.name, mark: ORGANIZATION_MARK },
    { name: partner.focalName ?? '', mark: CONTACT_MARK },
  ].sort((a, b) => b.name.length - a.name.length);
}

/** Devolve os nomes às marcas. Só o texto que o docente lê passa por aqui. */
function restoreNames(text: string, partner?: PartnerNames): string {
  if (!partner) return text;
  return text
    .replaceAll(ORGANIZATION_MARK, () => partner.name)
    .replaceAll(CONTACT_MARK, () => 'ponto focal');
}

/** Mantém a ordem da primeira vez em que cada pessoa aparece. */
function uniquePeople(people: FoundPerson[]): FoundPerson[] {
  const byKey = new Map(
    people.map((person) => [`${person.kind}:${person.excerpt}`, person]),
  );
  return [...byKey.values()];
}
