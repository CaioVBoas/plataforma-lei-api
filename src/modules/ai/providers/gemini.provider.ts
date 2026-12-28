import {
  AiGenerateRequest,
  AiGeneration,
  AiProvider,
  AiProviderError,
  AiProviderErrorKind,
  AiStopReason,
} from '../aiProvider';

/** Versão fixa: um apelido `-latest` mudaria o comportamento da IA sozinho. */
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_DEFAULT_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta';

const MAX_ERROR_MESSAGE_LENGTH = 500;

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'ESCALATION',
]);

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  modelVersion?: string;
}

interface GeminiErrorBody {
  error?: {
    status?: string;
    message?: string;
    details?: { '@type'?: string; retryDelay?: string }[];
  };
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs: number;
}

/**
 * Usa `generateContent`, e não a API Interactions: a Interactions guarda as
 * conversas por padrão e não documenta como informa um bloqueio por segurança.
 */
export class GeminiProvider extends AiProvider {
  readonly name = 'gemini';
  readonly model: string;
  // Campo privado de verdade: não aparece se o objeto for impresso num log.
  readonly #apiKey: string;
  private readonly url: string;
  private readonly timeoutMs: number;

  constructor(options: GeminiOptions) {
    super();
    this.model = options.model;
    this.#apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs;
    this.url = `${options.baseUrl}/models/${encodeURIComponent(options.model)}:generateContent`;
  }

  async generate(request: AiGenerateRequest): Promise<AiGeneration> {
    const { response, body } = await this.post({
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: 'user', parts: [{ text: request.input }] }],
      generationConfig: {
        maxOutputTokens: request.maxOutputTokens,
        responseFormat: {
          text: { mimeType: 'APPLICATION_JSON', schema: request.jsonSchema },
        },
      },
    });

    if (!response.ok) throw this.toHttpError(response, body);

    const parsed = parseJsonObject<GeminiResponse>(body);
    if (!parsed) {
      throw new AiProviderError(
        'unavailable',
        `HTTP ${response.status} com corpo que não é JSON`,
      );
    }
    return this.toGeneration(parsed);
  }

  private async post(
    payload: unknown,
  ): Promise<{ response: Response; body: string }> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': this.#apiKey,
        },
        body: JSON.stringify(payload),
        // O fetch repassaria a chave ao destino de um redirecionamento.
        redirect: 'error',
        signal,
      });
      return { response, body: await response.text() };
    } catch (error) {
      if (signal.aborted) {
        throw new AiProviderError(
          'timeout',
          `Sem resposta em ${this.timeoutMs} ms`,
        );
      }
      throw new AiProviderError(
        'unavailable',
        `Falha de rede (${networkErrorCode(error)})`,
      );
    }
  }

  private toGeneration(response: GeminiResponse): AiGeneration {
    const candidate = response.candidates?.[0];
    const usage = response.usageMetadata;
    const text = (candidate?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');

    return {
      text,
      model: response.modelVersion ?? this.model,
      inputTokens: usage?.promptTokenCount ?? null,
      outputTokens: usage
        ? (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0)
        : null,
      ...readStopReason(response),
    };
  }

  private toHttpError(response: Response, body: string): AiProviderError {
    const error = parseJsonObject<GeminiErrorBody>(body)?.error;
    const description = [
      `HTTP ${response.status}`,
      error?.status,
      error?.message,
    ]
      .filter(Boolean)
      .join(' - ')
      // O Google cita a chave em alguns erros (ex.: chave suspensa).
      .replaceAll(this.#apiKey, '***')
      .slice(0, MAX_ERROR_MESSAGE_LENGTH);

    return new AiProviderError(
      httpErrorKind(response.status),
      description,
      readRetryDelayMs(response, error),
    );
  }
}

function readStopReason(
  response: GeminiResponse,
): Pick<AiGeneration, 'stopReason' | 'stopDetail'> {
  const blockReason = response.promptFeedback?.blockReason;
  if (blockReason) return { stopReason: 'blocked', stopDetail: blockReason };

  const finishReason = response.candidates?.[0]?.finishReason;
  return { stopReason: toStopReason(finishReason), stopDetail: finishReason };
}

function toStopReason(finishReason: string | undefined): AiStopReason {
  if (finishReason === 'STOP') return 'completed';
  if (finishReason === 'MAX_TOKENS') return 'truncated';
  if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
    return 'blocked';
  }
  return 'other';
}

function httpErrorKind(status: number): AiProviderErrorKind {
  if (status === 429) return 'rate-limit';
  if (status === 408) return 'timeout';
  return status >= 500 ? 'unavailable' : 'rejected';
}

/** A espera vem no `RetryInfo` do erro (ex.: "34.07s") ou em `Retry-After`. */
function readRetryDelayMs(
  response: Response,
  error: GeminiErrorBody['error'],
): number | undefined {
  const retryDelay = Array.isArray(error?.details)
    ? error.details.find((detail) => detail.retryDelay)?.retryDelay
    : undefined;
  const seconds = Number.parseFloat(
    retryDelay ?? response.headers.get('retry-after') ?? '',
  );
  return seconds >= 0 ? Math.ceil(seconds * 1000) : undefined;
}

function parseJsonObject<T extends object>(body: string): T | null {
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

/** Só o código: a mensagem do fetch pode citar cabeçalhos, e com eles a chave. */
function networkErrorCode(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause
    ? String(cause.code)
    : 'sem código';
}
