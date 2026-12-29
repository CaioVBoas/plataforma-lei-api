import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, StatusExecucaoIa, TipoExecucaoIa } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../database/prisma.service';
import {
  AiGenerateRequest,
  AiGeneration,
  AiProvider,
  AiProviderError,
} from './aiProvider';
import { AI_RUNTIME, AiPrices } from './aiRuntime';
import type { AiRuntime } from './aiRuntime';

const MAX_ATTEMPTS = 3;
const FIRST_RETRY_WAIT_MS = 1_000;
const RETRY_JITTER_MS = 250;
/** Espera maior que esta não segura quem chamou: volta em `retryAfterMs`. */
const MAX_RETRY_WAIT_MS = 20_000;
/** Inclui o raciocínio do modelo, que também gasta tokens de saída. */
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;
/** Até onde o limite cresce quando a resposta vem cortada. */
const MAX_OUTPUT_TOKENS_ON_RETRY = 32_768;
const TOKENS_PER_MTOK = 1_000_000;
const LONE_SURROGATE = /\p{Surrogate}/gu;

export interface AiRunRequest<S extends z.ZodObject> {
  kind: TipoExecucaoIa;
  demandId: number | null;
  /** Docente sobre cujas turmas é a chamada, para apagar o texto se ele sair. */
  professorId?: number;
  prompt: { version: string; system: string };
  /**
   * Gravado inteiro no banco e enviado ao provedor. Nunca inclua nome, e-mail
   * ou telefone de contato.
   */
  input: Prisma.InputJsonObject;
  /**
   * Precisa caber em JSON Schema: `z.date()`, `z.bigint()` e afins fazem o
   * `run` lançar erro antes de chamar o provedor. `refine` e `transform` são
   * aceitos, mas o provedor não os conhece; só a validação os aplica.
   */
  schema: S;
  maxOutputTokens?: number;
  /**
   * Perguntado antes de cada tentativa. Se responder `false`, nada mais vai ao
   * provedor e o resultado é `CANCELADA`.
   */
  isStillWanted?: () => Promise<boolean>;
}

export type AiFailureReason =
  | 'INDISPONIVEL'
  | 'LIMITE_ATINGIDO'
  | 'ERRO_PROVEDOR'
  | 'BLOQUEADO'
  | 'SAIDA_INVALIDA'
  | 'REGISTRO_FALHOU'
  | 'CANCELADA';

export interface AiFailure {
  ok: false;
  reason: AiFailureReason;
  /** Espera pedida pelo provedor antes de tentar de novo. */
  retryAfterMs?: number;
  /** Registros de todas as tentativas, na ordem. */
  runIds: number[];
}

export type AiResult<T> =
  { ok: true; data: T; runId: number; runIds: number[] } | AiFailure;

type AttemptOutcome<T> =
  | { ok: true; data: T; output: Prisma.InputJsonObject; usage: AiGeneration }
  | {
      ok: false;
      reason: AiFailureReason;
      status: StatusExecucaoIa;
      error: string;
      canRetry: boolean;
      retryAfterMs?: number;
      usage?: AiGeneration;
    };

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(AI_RUNTIME) private readonly runtime: AiRuntime,
  ) {}

  /** Falso sem provedor configurado: todo `run` responde `INDISPONIVEL`. */
  get isAvailable(): boolean {
    return this.runtime.provider !== null;
  }

  /**
   * Reescreve os textos já gravados, para tirar um dado que só se descobriu
   * depois de gravar. Lança erro se não conseguir.
   */
  async redactRuns(
    where:
      { demandId: number; kind?: TipoExecucaoIa } | { id: { in: number[] } },
    replace: (text: string) => string,
  ): Promise<void> {
    const runs = await this.prisma.aiRun.findMany({
      where,
      select: {
        id: true,
        input: true,
        output: true,
        rawOutput: true,
        error: true,
      },
    });
    for (const { id, input, output, rawOutput, error } of runs) {
      await this.prisma.aiRun.update({
        where: { id },
        data: {
          input: replaceStrings(input, replace),
          ...(output === null
            ? {}
            : { output: replaceStrings(output, replace) }),
          rawOutput: rawOutput && replace(rawOutput),
          error: error && replace(error),
        },
      });
    }
  }

  async run<S extends z.ZodObject>(
    request: AiRunRequest<S>,
  ): Promise<AiResult<z.output<S>>> {
    const { provider } = this.runtime;
    if (!provider) return { ok: false, reason: 'INDISPONIVEL', runIds: [] };

    const input = storableInput(request.input);
    let generateRequest: AiGenerateRequest = {
      system: request.prompt.system,
      input: JSON.stringify(input),
      jsonSchema: z.toJSONSchema(request.schema, { io: 'input' }),
      maxOutputTokens: request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    };

    const runIds: number[] = [];
    for (let attempt = 1; ; attempt++) {
      if (request.isStillWanted && !(await request.isStillWanted())) {
        return { ok: false, reason: 'CANCELADA', runIds };
      }
      const startedAt = performance.now();
      const outcome = await this.attempt(
        provider,
        generateRequest,
        request.schema,
      );
      const latencyMs = Math.round(performance.now() - startedAt);

      const runId = await this.record({ ...request, input }, outcome, {
        provider,
        attempt,
        latencyMs,
      });
      if (runId === null) {
        return { ok: false, reason: 'REGISTRO_FALHOU', runIds };
      }
      runIds.push(runId);
      if (outcome.ok) return { ok: true, data: outcome.data, runId, runIds };

      this.logger.warn(
        `${request.kind} da demanda ${request.demandId ?? '-'}: tentativa ${attempt} falhou (${outcome.reason}, registro ${runId}).`,
      );

      const waitMs = Math.max(outcome.retryAfterMs ?? 0, backoffMs(attempt));
      if (
        !outcome.canRetry ||
        attempt === MAX_ATTEMPTS ||
        waitMs > MAX_RETRY_WAIT_MS
      ) {
        return {
          ok: false,
          reason: outcome.reason,
          retryAfterMs: outcome.retryAfterMs,
          runIds,
        };
      }
      if (outcome.usage?.stopReason === 'truncated') {
        generateRequest = {
          ...generateRequest,
          maxOutputTokens: raiseTokenLimit(generateRequest.maxOutputTokens),
        };
      }
      await sleep(waitMs);
    }
  }

  private async attempt<S extends z.ZodObject>(
    provider: AiProvider,
    request: AiGenerateRequest,
    schema: S,
  ): Promise<AttemptOutcome<z.output<S>>> {
    try {
      const generation = await provider.generate(request);
      return await this.validate(generation, schema);
    } catch (error) {
      return describeProviderFailure(error);
    }
  }

  private async validate<S extends z.ZodObject>(
    generation: AiGeneration,
    schema: S,
  ): Promise<AttemptOutcome<z.output<S>>> {
    const { stopReason, stopDetail, text } = generation;
    if (stopReason === 'blocked') {
      return {
        ok: false,
        reason: 'BLOQUEADO',
        status: 'ERRO_PROVEDOR',
        error: `Resposta bloqueada pelo provedor (${stopDetail ?? 'sem motivo'})`,
        canRetry: false,
        usage: generation,
      };
    }
    if (stopReason === 'other') {
      return {
        ok: false,
        reason: 'ERRO_PROVEDOR',
        status: 'ERRO_PROVEDOR',
        error: `Resposta interrompida (${stopDetail ?? 'sem motivo'})`,
        canRetry: true,
        usage: generation,
      };
    }

    const invalid = (
      error: string,
      canRetry = true,
    ): AttemptOutcome<never> => ({
      ok: false,
      reason: 'SAIDA_INVALIDA',
      status: 'SAIDA_INVALIDA',
      error,
      canRetry,
      usage: generation,
    });
    if (stopReason === 'truncated') {
      return invalid('Resposta cortada pelo limite de tokens');
    }
    if (!text.trim()) return invalid('Resposta vazia');

    let output: unknown;
    let isStorable = true;
    try {
      output = JSON.parse(text, (key, value: unknown) => {
        isStorable &&= isStorableText(key);
        if (typeof value === 'string') isStorable &&= isStorableText(value);
        return value;
      });
    } catch {
      return invalid('A resposta não é JSON');
    }
    if (!isStorable) {
      return invalid('A resposta tem caracteres que o banco não aceita');
    }

    let parsed: z.ZodSafeParseResult<z.output<S>>;
    try {
      parsed = await schema.safeParseAsync(output);
    } catch (error) {
      return invalid(`O schema lançou um erro (${errorName(error)})`, false);
    }
    if (!parsed.success) {
      return invalid(`Fora do schema: ${z.prettifyError(parsed.error)}`);
    }
    return {
      ok: true,
      data: parsed.data,
      output: output as Prisma.InputJsonObject,
      usage: generation,
    };
  }

  /** Devolve o id do registro, ou `null` se não foi possível gravar. */
  private async record<S extends z.ZodObject>(
    request: AiRunRequest<S>,
    outcome: AttemptOutcome<z.output<S>>,
    call: { provider: AiProvider; attempt: number; latencyMs: number },
  ): Promise<number | null> {
    const { usage } = outcome;
    try {
      const run = await this.prisma.aiRun.create({
        data: {
          demandId: request.demandId,
          professorId: request.professorId,
          kind: request.kind,
          status: outcome.ok ? 'OK' : outcome.status,
          provider: call.provider.name,
          model: usage?.model ?? call.provider.model,
          promptVersion: request.prompt.version,
          input: request.input,
          ...(outcome.ok
            ? { output: outcome.output }
            : {
                error: storableText(outcome.error),
                rawOutput: usage?.text ? storableText(usage.text) : null,
              }),
          inputTokens: usage?.inputTokens,
          outputTokens: usage?.outputTokens,
          costUsd: costOf(usage, this.runtime.prices),
          latencyMs: call.latencyMs,
          attempt: call.attempt,
        },
        select: { id: true },
      });
      return run.id;
    } catch (error) {
      // Só o tipo do erro: a mensagem do Prisma pode citar os dados gravados.
      this.logger.error(
        `${request.kind} da demanda ${request.demandId ?? '-'}: resultado descartado, o registro não foi gravado (${describeRecordError(error)}).`,
      );
      return null;
    }
  }
}

function describeProviderFailure(error: unknown): AttemptOutcome<never> {
  if (!(error instanceof AiProviderError)) {
    return {
      ok: false,
      reason: 'ERRO_PROVEDOR',
      status: 'ERRO_PROVEDOR',
      error: `Erro inesperado (${errorName(error)})`,
      canRetry: false,
    };
  }
  return {
    ok: false,
    reason: error.kind === 'rate-limit' ? 'LIMITE_ATINGIDO' : 'ERRO_PROVEDOR',
    status: 'ERRO_PROVEDOR',
    error: error.message,
    canRetry: error.kind !== 'rejected',
    retryAfterMs: error.retryAfterMs,
  };
}

function describeRecordError(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  return errorName(error);
}

/** Só o tipo: a mensagem pode citar os dados da demanda. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function costOf(
  usage: AiGeneration | undefined,
  prices: AiPrices | null,
): number | null {
  if (!prices || !usage) return null;
  if (usage.inputTokens === null || usage.outputTokens === null) return null;
  return (
    (usage.inputTokens * prices.inputPerMtok +
      usage.outputTokens * prices.outputPerMtok) /
    TOKENS_PER_MTOK
  );
}

function replaceStrings(
  json: Prisma.JsonValue,
  replace: (text: string) => string,
): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(json), (_key, value: unknown) =>
    typeof value === 'string' ? replace(value) : value,
  ) as Prisma.InputJsonValue;
}

/** O Postgres recusa o caractere nulo e, em jsonb, surrogate sem par. */
function storableText(text: string): string {
  return text.replaceAll('\0', '').replace(LONE_SURROGATE, '\uFFFD');
}

function isStorableText(text: string): boolean {
  return storableText(text) === text;
}

/** O provedor recebe o mesmo texto que fica gravado. */
function storableInput(input: Prisma.InputJsonObject): Prisma.InputJsonObject {
  return JSON.parse(JSON.stringify(input), (_key, value: unknown) =>
    typeof value === 'string' ? storableText(value) : value,
  ) as Prisma.InputJsonObject;
}

function raiseTokenLimit(current: number): number {
  return Math.max(current, Math.min(current * 2, MAX_OUTPUT_TOKENS_ON_RETRY));
}

function backoffMs(attempt: number): number {
  return (
    FIRST_RETRY_WAIT_MS * 2 ** (attempt - 1) + Math.random() * RETRY_JITTER_MS
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
