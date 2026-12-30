import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiProvider } from './aiProvider';
import { FakeAiProvider } from './providers/fake.provider';
import {
  GEMINI_DEFAULT_BASE_URL,
  GEMINI_DEFAULT_MODEL,
  GeminiProvider,
} from './providers/gemini.provider';

export const AI_RUNTIME = Symbol('AI_RUNTIME');

const DEFAULT_TIMEOUT_MS = 30_000;

/** Preço em dólares por milhão de tokens. */
export interface AiPrices {
  inputPerMtok: number;
  outputPerMtok: number;
}

export interface AiRuntime {
  /** `null` deixa a IA indisponível, sem impedir a API de subir. */
  provider: AiProvider | null;
  /** `null` quando não há preço configurado: o custo fica desconhecido. */
  prices: AiPrices | null;
}

/**
 * Configuração errada não derruba a API, ao contrário do e-mail: sem IA, a
 * demanda espera a triagem; sem API, a plataforma inteira para.
 */
export function createAiRuntime(config: ConfigService): AiRuntime {
  const logger = new Logger('AiModule');
  try {
    const provider = createProvider(config);
    if (!provider) logger.log('AI_PROVIDER vazio: IA indisponível.');
    return { provider, prices: readPrices(config) };
  } catch (error) {
    logger.error(`IA indisponível: ${(error as Error).message}`);
    return { provider: null, prices: null };
  }
}

function createProvider(config: ConfigService): AiProvider | null {
  const name = readText(config, 'AI_PROVIDER')?.toLowerCase();
  switch (name) {
    case undefined:
      return null;
    case 'fake':
      if (readText(config, 'APP_ENV') === 'production') {
        throw new Error('AI_PROVIDER=fake não é aceito em produção.');
      }
      return new FakeAiProvider();
    case 'gemini':
      return createGemini(config);
    default:
      throw new Error(`AI_PROVIDER desconhecido: ${name}.`);
  }
}

function createGemini(config: ConfigService): GeminiProvider {
  const apiKey = readText(config, 'GEMINI_API_KEY');
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY é obrigatória com AI_PROVIDER=gemini.');
  }
  const baseUrl = readText(config, 'AI_BASE_URL') ?? GEMINI_DEFAULT_BASE_URL;
  if (!URL.canParse(baseUrl)) throw new Error('AI_BASE_URL inválida.');

  const timeoutMs = readNumber(config, 'AI_TIMEOUT_MS') ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs === 0) {
    throw new Error('AI_TIMEOUT_MS deve ser um inteiro maior que zero.');
  }

  return new GeminiProvider({
    apiKey,
    model: readText(config, 'AI_MODEL') ?? GEMINI_DEFAULT_MODEL,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    timeoutMs,
  });
}

function readPrices(config: ConfigService): AiPrices | null {
  const inputPerMtok = readNumber(config, 'AI_PRICE_INPUT_PER_MTOK');
  const outputPerMtok = readNumber(config, 'AI_PRICE_OUTPUT_PER_MTOK');
  if (inputPerMtok === undefined || outputPerMtok === undefined) return null;
  return { inputPerMtok, outputPerMtok };
}

function readNumber(config: ConfigService, name: string): number | undefined {
  const text = readText(config, name);
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} inválido.`);
  }
  return value;
}

/** O Compose repassa variável não definida como texto vazio. */
function readText(config: ConfigService, name: string): string | undefined {
  return config.get<string>(name)?.trim() || undefined;
}
