import { Injectable } from '@nestjs/common';
import { FoundPerson, maskText } from '../../common/utils/maskText';
import { replacePeople } from '../triage/personalData';
import { AiFailure, AiService } from '../ai/ai.service';
import {
  TECHNICAL_TEXT_PROMPT,
  TECHNICAL_TEXT_PROMPT_VERSION,
  technicalTextSchema,
} from './technicalText.prompt';
import { findProblems, usefulText } from './technicalTextCheck';

export interface TechnicalTextRequest {
  demandId: number | null;
  question: string;
  /** A resposta da organização. */
  answer: string;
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
  }: TechnicalTextRequest): Promise<TechnicalTextResult> {
    const sent = { question: maskText(question), answer: maskText(answer) };
    const seen: FoundPerson[] = [];
    const result = await this.ai.run({
      kind: 'TRADUCAO',
      demandId,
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
    // Só se sabe das pessoas depois da chamada, que já as gravou
    if (people.length && result.runIds.length) {
      await this.ai.redactRuns({ id: { in: result.runIds } }, (text) =>
        replacePeople(text, people),
      );
    }
    if (!result.ok) return { ...result, people };

    return {
      ok: true,
      technicalText: usefulText(result.data, sent.answer),
      people,
      runId: result.runId,
      runIds: result.runIds,
    };
  }
}

/** Mantém a ordem da primeira vez em que cada pessoa aparece. */
function uniquePeople(people: FoundPerson[]): FoundPerson[] {
  const byKey = new Map(
    people.map((person) => [`${person.kind}:${person.excerpt}`, person]),
  );
  return [...byKey.values()];
}
