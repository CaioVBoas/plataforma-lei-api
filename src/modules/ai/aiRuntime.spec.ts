import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createAiRuntime } from './aiRuntime';

const GEMINI = { AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'chave-de-teste' };

describe('createAiRuntime', () => {
  const errorLog = jest.spyOn(Logger.prototype, 'error').mockReturnValue();
  jest.spyOn(Logger.prototype, 'log').mockReturnValue();

  beforeEach(() => errorLog.mockClear());
  afterAll(() => jest.restoreAllMocks());

  function runtime(env: Record<string, string | undefined>) {
    const config = new ConfigService(env);
    jest.spyOn(config, 'get').mockImplementation((name: string) => env[name]);
    return createAiRuntime(config);
  }

  it.each([{}, { AI_PROVIDER: '', GEMINI_API_KEY: '' }])(
    'fica indisponível, sem erro, quando nada foi configurado (%j)',
    (env) => {
      expect(runtime(env)).toEqual({ provider: null, prices: null });
      expect(errorLog).not.toHaveBeenCalled();
    },
  );

  it('usa o modelo padrão do Gemini e aceita outro por configuração', () => {
    expect(runtime(GEMINI).provider).toMatchObject({
      name: 'gemini',
      model: 'gemini-flash-lite-latest',
    });
    expect(runtime({ ...GEMINI, AI_MODEL: 'outro' }).provider?.model).toBe(
      'outro',
    );
  });

  it.each([
    [{ AI_PROVIDER: 'gemini' }],
    [{ AI_PROVIDER: 'desconhecido' }],
    [{ ...GEMINI, AI_BASE_URL: 'sem-protocolo' }],
    [{ ...GEMINI, AI_TIMEOUT_MS: '0' }],
    [{ ...GEMINI, AI_PRICE_INPUT_PER_MTOK: '0,30' }],
    [{ AI_PROVIDER: 'fake', APP_ENV: 'production' }],
  ])('fica indisponível e avisa no log com %j', (env) => {
    expect(runtime(env).provider).toBeNull();
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0][0]).not.toContain(GEMINI.GEMINI_API_KEY);
  });

  it('só tem preço quando os dois valores foram informados', () => {
    const input = { ...GEMINI, AI_PRICE_INPUT_PER_MTOK: '0.3' };

    expect(runtime(input).prices).toBeNull();
    expect(
      runtime({ ...input, AI_PRICE_OUTPUT_PER_MTOK: '2.5' }).prices,
    ).toEqual({ inputPerMtok: 0.3, outputPerMtok: 2.5 });
  });
});
