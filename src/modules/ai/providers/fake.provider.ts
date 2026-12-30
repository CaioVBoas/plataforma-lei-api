import {
  AiGenerateRequest,
  AiGeneration,
  AiProvider,
  AiProviderError,
} from '../aiProvider';

const FAKE_TEXT = 'Resposta simulada';
const CHARS_PER_TOKEN = 4;

interface SampleSchema {
  type?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: SampleSchema[];
  oneOf?: SampleSchema[];
  properties?: Record<string, SampleSchema>;
  required?: string[];
  items?: SampleSchema;
  minItems?: number;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  exclusiveMinimum?: number;
}

/**
 * Provedor sem rede, para testes, CI e desenvolvimento. Sem nada na fila,
 * monta sempre a mesma resposta a partir de tipos, enums, `required` e limites
 * mínimos do schema. Para o resto (`pattern`, `format`, `multipleOf`, `$ref`,
 * `refine`), ela pode sair inválida: defina a resposta com `enqueue`.
 */
export class FakeAiProvider extends AiProvider {
  readonly name = 'fake';
  readonly model = 'fake';
  readonly requests: AiGenerateRequest[] = [];
  private readonly queue: (Partial<AiGeneration> | AiProviderError)[] = [];

  /** Define as próximas respostas, uma por chamada. */
  enqueue(...outcomes: (Partial<AiGeneration> | AiProviderError)[]): void {
    this.queue.push(...outcomes);
  }

  generate(request: AiGenerateRequest): Promise<AiGeneration> {
    this.requests.push(request);
    const next = this.queue.shift();
    if (next instanceof AiProviderError) return Promise.reject(next);

    const text = next?.text ?? JSON.stringify(sampleFrom(request.jsonSchema));
    return Promise.resolve({
      text,
      model: this.model,
      inputTokens: countTokens(request.system + request.input),
      outputTokens: countTokens(text),
      stopReason: 'completed',
      ...next,
    });
  }
}

function countTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function sampleFrom(schema: SampleSchema): unknown {
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants) return sampleFrom(variants[0]);

  switch (schema.type) {
    case 'object':
      return Object.fromEntries(
        (schema.required ?? []).map((key) => [
          key,
          sampleFrom(schema.properties?.[key] ?? {}),
        ]),
      );
    case 'array':
      return Array.from({ length: schema.minItems ?? 0 }, () =>
        sampleFrom(schema.items ?? {}),
      );
    case 'string':
      return FAKE_TEXT.padEnd(schema.minLength ?? 0, '.').slice(
        0,
        schema.maxLength,
      );
    case 'integer':
    case 'number':
      return sampleNumber(schema);
    case 'boolean':
      return false;
    default:
      return null;
  }
}

function sampleNumber(schema: SampleSchema): number {
  const minimum =
    schema.exclusiveMinimum !== undefined
      ? schema.exclusiveMinimum + 1
      : (schema.minimum ?? 0);
  return Math.max(0, minimum);
}
