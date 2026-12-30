export interface AiGenerateRequest {
  /** Instruções do sistema. Texto de organização ou docente nunca entra aqui. */
  system: string;
  /** Dados a analisar, já em texto. O provedor os envia separados de `system`. */
  input: string;
  jsonSchema: Record<string, unknown>;
  maxOutputTokens: number;
}

export type AiStopReason = 'completed' | 'truncated' | 'blocked' | 'other';

export interface AiGeneration {
  text: string;
  /** Modelo que respondeu; difere do configurado quando este é um apelido. */
  model: string;
  /** `null` quando o provedor não informou. */
  inputTokens: number | null;
  /** Tudo o que é cobrado como saída, inclusive raciocínio. */
  outputTokens: number | null;
  stopReason: AiStopReason;
  /** Motivo original do provedor, só para registro. */
  stopDetail?: string;
}

/** Contrato de um provedor de IA. Só o `AiService` fala com ele. */
export abstract class AiProvider {
  abstract readonly name: string;
  abstract readonly model: string;

  /** Falha de rede ou de HTTP vira `AiProviderError`. */
  abstract generate(request: AiGenerateRequest): Promise<AiGeneration>;
}

export type AiProviderErrorKind =
  'timeout' | 'rate-limit' | 'unavailable' | 'rejected';

export class AiProviderError extends Error {
  constructor(
    readonly kind: AiProviderErrorKind,
    /** Vai para o log e para o banco: nunca pode conter a chave. */
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = AiProviderError.name;
  }
}
