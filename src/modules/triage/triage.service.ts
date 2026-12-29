import { Injectable, Logger } from '@nestjs/common';
import { AiFailureReason, AiService } from '../ai/ai.service';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { CourseCatalogService } from '../courseCatalog/courseCatalog.service';
import { earliestPeriods } from './courseLevels';
import {
  CheckContext,
  CheckedDecision,
  checkDecision,
  visibleTexts,
} from './decisionCheck';
import { normalizeText } from './literalText';
import { numberPassages } from './passages';
import {
  maskContactData,
  maskPeople,
  OrganizationText,
  replacePeople,
} from './personalData';
import {
  dropInternalSentences,
  lacksAccents,
  usesInternalTerm,
} from './plainText';
import { decisionPrompt, promptVersion, searchPrompt } from './triage.prompt';
import {
  askingDecisionSchema,
  DecisionOutput,
  finalDecisionSchema,
  SearchOutput,
  searchSchema,
} from './triage.schemas';
import {
  PersonalDataKind,
  TriageClarification,
  TriageDecision,
  TriageRequest,
  TriageResult,
} from './triage.types';

/** Depois disso, a demanda é publicada com a lacuna escrita nos riscos. */
export const MAX_QUESTION_ROUNDS = 2;
const MAX_SEARCH_ROUNDS = 3;

/**
 * O que fazer quando o texto identifica alguém: `RETURN` devolve para a
 * organização retirar; `FLAG` só sinaliza. O PO ainda vai decidir.
 */
export const PERSONAL_DATA_POLICY = 'RETURN' as 'RETURN' | 'FLAG';

/** Para quando o modelo diz que o pedido não cabe no semestre e publica assim mesmo. */
const SCOPE_QUESTION = {
  text: 'O pedido de vocês é maior do que uma turma consegue fazer de uma vez. Qual parte ajudaria mais se ficasse pronta primeiro?',
  exampleAnswer:
    'A lista de espera, porque é o que mais dá confusão toda semana.',
};
const SCOPE_REASON =
  'Entendemos o problema, mas o pedido é grande para uma turma só. Precisamos saber por onde começar.';

/** Quando nada do motivo escrito pelo modelo pode ser mostrado. */
const DEFAULT_REASONS: Record<DecisionOutput['decision'], string> = {
  PUBLICAR: 'Entendemos o problema, e a demanda segue para os docentes.',
  PERGUNTAR: 'Falta uma informação para a demanda seguir.',
  BARRAR:
    'O pedido, como está escrito, não pode seguir. Vocês podem reescrever e enviar de novo.',
};

const PERSONAL_DATA_NAMES: Record<PersonalDataKind, string> = {
  NOME: 'nome completo',
  DOCUMENTO: 'número de documento',
  TELEFONE: 'telefone',
  EMAIL: 'e-mail',
  ENDERECO: 'endereço',
  SAUDE: 'informação de saúde',
};

@Injectable()
export class TriageService {
  private readonly logger = new Logger(TriageService.name);

  constructor(
    private readonly ai: AiService,
    private readonly courseCatalog: CourseCatalogService,
  ) {}

  /**
   * Só avalia: não lê nem grava a demanda. `isStillWanted` é perguntado antes
   * de cada envio ao provedor.
   */
  async triage(
    request: TriageRequest,
    isStillWanted?: () => Promise<boolean>,
  ): Promise<TriageResult> {
    const catalog = await this.courseCatalog.list();
    if (!catalog.length) {
      this.logger.error('Catálogo de cadeiras vazio: rode catalog:import.');
      return { ok: false, step: 'BUSCA', reason: 'INDISPONIVEL' };
    }
    const version = promptVersion(catalog);
    const { found: contacts, ...sent } = maskContactData(request);

    const search = await this.findCandidates(
      request,
      catalog,
      version,
      sent,
      isStillWanted,
    );
    if (!search.ok) return search;

    const candidates = pickCourses(catalog, search.data.candidates);
    const { found: people, ...anonymous } = maskPeople(
      sent,
      search.data.people,
    );
    const { passages, prompt } = numberPassages(candidates);
    const context: CheckContext = {
      candidates: new Map(candidates.map((course) => [course.key, course])),
      passages,
      periods: earliestPeriods(catalog),
    };
    const organizationText = JSON.stringify(request);
    let isFirstAnswer = true;
    const canAsk = request.round < MAX_QUESTION_ROUNDS;
    const decision = await this.ai.run({
      isStillWanted,
      kind: 'TRIAGEM',
      demandId: request.demandId,
      prompt: {
        version: `${version}/decisao`,
        system: decisionPrompt(prompt),
      },
      input: {
        candidates: [...context.candidates.keys()],
        canAsk,
        ...anonymous,
      },
      schema: (canAsk
        ? askingDecisionSchema
        : (finalDecisionSchema as unknown as typeof askingDecisionSchema)
      ).superRefine((output, issues) => {
        for (const message of checkDecision(output, context).problems) {
          issues.addIssue({ code: 'custom', message });
        }
        if (repeatsQuestion(output, request.clarifications)) {
          issues.addIssue({ code: 'custom', message: 'pergunta já feita' });
        }
        // Texto feio vale uma nova tentativa, não deixar a demanda parada
        if (isFirstAnswer) {
          for (const message of textProblems(output, organizationText)) {
            issues.addIssue({ code: 'custom', message });
          }
        }
        isFirstAnswer = false;
      }),
    });
    if (!decision.ok) return { ...decision, step: 'DECISAO' };

    return {
      ok: true,
      triage: toTriage(decision.data, checkDecision(decision.data, context), {
        canAsk,
        organizationText,
        clarifications: anonymous.clarifications,
        anonymousDescription: anonymous.answers.today,
        canAskScope:
          canAsk &&
          !request.clarifications.some(
            ({ question }) => question === SCOPE_QUESTION.text,
          ),
        personalData: [...contacts, ...people],
        promptVersion: version,
        runIds: [search.runId, decision.runId],
      }),
    };
  }

  /** Repete a busca quando nenhuma cadeira devolvida existe no catálogo. */
  private async findCandidates(
    request: TriageRequest,
    catalog: CatalogCourse[],
    version: string,
    input: OrganizationText,
    isStillWanted?: () => Promise<boolean>,
  ): Promise<
    | { ok: true; runId: number; data: SearchOutput }
    | {
        ok: false;
        step: 'BUSCA';
        reason: AiFailureReason;
        retryAfterMs?: number;
      }
  > {
    // Soma as tentativas: um nome visto numa delas pode faltar na seguinte
    const people: SearchOutput['people'] = [];
    for (let round = 1; ; round++) {
      const search = await this.ai.run({
        kind: 'TRIAGEM',
        demandId: request.demandId,
        prompt: { version: `${version}/busca`, system: searchPrompt(catalog) },
        input: { ...input },
        schema: searchSchema,
        isStillWanted,
      });
      if (!search.ok) return { ...search, step: 'BUSCA' };

      const { candidates } = search.data;
      people.push(...search.data.people);
      if (people.length && request.demandId !== null) {
        await this.ai.redactRuns({ demandId: request.demandId }, (text) =>
          replacePeople(text, people),
        );
      }
      if (!candidates.length || pickCourses(catalog, candidates).length > 0) {
        return {
          ok: true,
          runId: search.runId,
          data: { ...search.data, people },
        };
      }
      if (round === MAX_SEARCH_ROUNDS) {
        return { ok: false, step: 'BUSCA', reason: 'SAIDA_INVALIDA' };
      }
    }
  }
}

function repeatsQuestion(
  output: DecisionOutput,
  asked: TriageClarification[],
): boolean {
  if (output.decision !== 'PERGUNTAR' || !output.question) return false;
  const text = normalizeText(output.question.text);
  return asked.some(({ question }) => normalizeText(question) === text);
}

function textProblems(
  output: DecisionOutput,
  organizationText: string,
): string[] {
  const question = output.question?.text ?? '';
  return [
    ...(visibleTexts(output).some(lacksAccents) ? ['texto sem acentos'] : []),
    ...(usesInternalTerm(`${output.reason} ${question}`, organizationText)
      ? ['fala em semestre, viabilidade ou escopo com a organização']
      : []),
  ];
}

function pickCourses(catalog: CatalogCourse[], keys: string[]) {
  const byKey = new Map(catalog.map((course) => [course.key, course]));
  return [...new Set(keys)].flatMap((key) => byKey.get(key) ?? []);
}

function toTriage(
  output: DecisionOutput,
  checked: CheckedDecision,
  run: {
    canAsk: boolean;
    canAskScope: boolean;
    organizationText: string;
    clarifications: TriageClarification[];
    anonymousDescription: string;
    personalData: PersonalDataKind[];
    promptVersion: string;
    runIds: number[];
  },
): TriageDecision {
  const analysis = {
    reason:
      dropInternalSentences(output.reason, run.organizationText) ||
      DEFAULT_REASONS[output.decision],
    risks:
      !run.canAsk && output.gap
        ? [`Ficou sem resposta: ${output.gap}`, ...output.risks]
        : output.risks,
    constraints: output.constraints,
    sensitive: output.sensitive,
    personalData: run.personalData,
    clarifications: run.clarifications,
    promptVersion: run.promptVersion,
    runIds: run.runIds,
    discarded: checked.discarded,
  };

  if (output.decision === 'BARRAR') {
    return {
      ...analysis,
      decision: 'BARRAR',
      blockKind: output.blockKind!,
    };
  }
  if (run.personalData.length && PERSONAL_DATA_POLICY === 'RETURN') {
    return {
      ...analysis,
      decision: 'BARRAR',
      blockKind: 'DADO_PESSOAL',
      reason: personalDataReason(run.personalData),
    };
  }
  if (output.decision === 'PERGUNTAR') {
    return { ...analysis, decision: 'PERGUNTAR', question: output.question! };
  }
  if (output.scopeFit === 'APERTADO_EXIGE_RECORTE' && run.canAskScope) {
    return {
      ...analysis,
      decision: 'PERGUNTAR',
      reason: SCOPE_REASON,
      question: SCOPE_QUESTION,
    };
  }
  return {
    ...analysis,
    decision: 'PUBLICAR',
    project: {
      title: output.title!,
      headline: output.headline!,
      skills: checked.skills,
      level: checked.level,
      scopeFit: output.scopeFit!,
      scopeCut:
        output.scopeFit === 'APERTADO_EXIGE_RECORTE' ? output.scopeCut : null,
      courses: checked.courses,
      anonymousDescription: run.anonymousDescription,
    },
  };
}

function personalDataReason(kinds: PersonalDataKind[]): string {
  const names = kinds.map((kind) => PERSONAL_DATA_NAMES[kind]);
  return `O texto traz dados que identificam pessoas (${names.join(', ')}). Retire esses dados e envie de novo. O problema pode ser contado sem dizer de quem se trata.`;
}
