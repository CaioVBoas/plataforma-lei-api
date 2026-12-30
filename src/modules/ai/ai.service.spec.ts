import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../database/prisma.service';
import { AiRunRequest, AiService } from './ai.service';
import { AiGeneration, AiProviderError } from './aiProvider';
import { AiPrices } from './aiRuntime';
import { FakeAiProvider } from './providers/fake.provider';

const schema = z.object({
  summary: z.string().min(1),
  level: z.enum(['INICIANTE', 'AVANCADO']),
});
const VALID = { summary: 'Agenda de consultas', level: 'AVANCADO' };
const REQUEST: AiRunRequest<typeof schema> = {
  kind: 'TRIAGEM',
  demandId: 7,
  prompt: { version: 'triagem-1', system: 'Classifique.' },
  input: { problem: 'A agenda é feita em papel.' },
  schema,
};

describe('AiService', () => {
  const create = jest.fn();
  const prisma = { aiRun: { create } } as unknown as PrismaService;
  const errorLog = jest.spyOn(Logger.prototype, 'error').mockReturnValue();
  jest.spyOn(Logger.prototype, 'warn').mockReturnValue();
  let provider: FakeAiProvider;

  beforeEach(() => {
    jest.useFakeTimers();
    errorLog.mockClear();
    create.mockReset();
    let id = 0;
    create.mockImplementation(() => Promise.resolve({ id: ++id }));
    provider = new FakeAiProvider();
  });
  afterEach(() => jest.useRealTimers());
  afterAll(() => jest.restoreAllMocks());

  async function run(
    prices: AiPrices | null = null,
    request: AiRunRequest<typeof schema> = REQUEST,
  ) {
    const service = new AiService(prisma, { provider, prices });
    const result = service.run(request);
    await jest.runAllTimersAsync();
    return result;
  }

  function rows(): Record<string, unknown>[] {
    return create.mock.calls.map(
      ([args]: [{ data: Record<string, unknown> }]) => args.data,
    );
  }

  const reply = (
    data: unknown,
    extra: Partial<AiGeneration> = {},
  ): Partial<AiGeneration> => ({ text: JSON.stringify(data), ...extra });

  it('devolve o resultado validado e grava entrada, saída, tokens e custo', async () => {
    provider.enqueue(
      reply(VALID, { model: 'm-001', inputTokens: 1000, outputTokens: 200 }),
    );

    const result = await run({ inputPerMtok: 0.3, outputPerMtok: 2.5 });

    expect(result).toEqual({
      ok: true,
      data: VALID,
      runId: 1,
      runIds: [1],
    });
    expect(rows()).toEqual([
      {
        demandId: 7,
        kind: 'TRIAGEM',
        status: 'OK',
        provider: 'fake',
        model: 'm-001',
        promptVersion: 'triagem-1',
        input: REQUEST.input,
        output: VALID,
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.0008,
        latencyMs: expect.any(Number) as number,
        attempt: 1,
      },
    ]);
  });

  it('manda a entrada separada da instrução', async () => {
    await run();

    expect(provider.requests[0]).toMatchObject({
      system: 'Classifique.',
      input: JSON.stringify(REQUEST.input),
      jsonSchema: { type: 'object', required: ['summary', 'level'] },
    });
  });

  it('fica indisponível sem provedor, sem gravar tentativa', async () => {
    const service = new AiService(prisma, { provider: null, prices: null });

    await expect(service.run(REQUEST)).resolves.toEqual({
      ok: false,
      reason: 'INDISPONIVEL',
      runIds: [],
    });
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['resposta vazia', { text: ' ' }],
    ['texto que não é JSON', { text: 'Claro! Aqui está:' }],
    ['JSON fora do schema', reply({ ...VALID, level: 'EXPERT' })],
    ['JSON cortado', { text: '{"summary":', stopReason: 'truncated' }],
  ] as [string, Partial<AiGeneration>][])(
    'grava %s como saída inválida e tenta de novo',
    async (_name, invalid) => {
      provider.enqueue(invalid, reply(VALID));

      expect(await run()).toEqual({
        ok: true,
        data: VALID,
        runId: 2,
        runIds: [1, 2],
      });
      expect(rows()).toMatchObject([
        {
          status: 'SAIDA_INVALIDA',
          rawOutput: invalid.text,
          error: expect.any(String) as string,
          attempt: 1,
        },
        { status: 'OK', attempt: 2 },
      ]);
    },
  );

  it('dobra o limite de tokens depois de uma resposta cortada', async () => {
    provider.enqueue({ text: '{', stopReason: 'truncated' }, reply(VALID));

    await run();

    const [first, second] = provider.requests;
    expect(second.maxOutputTokens).toBe(first.maxOutputTokens * 2);
  });

  it('não passa do teto de tokens nem reduz o limite pedido', async () => {
    const limitsFrom = async (maxOutputTokens: number) => {
      provider = new FakeAiProvider();
      provider.enqueue(
        { text: '{', stopReason: 'truncated' },
        { text: '{', stopReason: 'truncated' },
        reply(VALID),
      );
      await run(null, { ...REQUEST, maxOutputTokens });
      return provider.requests.map((sent) => sent.maxOutputTokens);
    };

    expect(await limitsFrom(20_000)).toEqual([20_000, 32_768, 32_768]);
    expect(await limitsFrom(40_000)).toEqual([40_000, 40_000, 40_000]);
  });

  it.each([
    ['caractere nulo', '\\u0000'],
    ['surrogate sem par', '\\ud83d'],
  ])(
    'trata %s na resposta como saída inválida e tenta de novo',
    async (_name, escape) => {
      const text = `{"summary":"a${escape}b","level":"AVANCADO"}`;
      provider.enqueue({ text }, reply(VALID));

      expect(await run()).toMatchObject({ ok: true, runId: 2 });
      expect(rows()[0]).toMatchObject({
        status: 'SAIDA_INVALIDA',
        rawOutput: text,
      });
    },
  );

  it('aceita emoji, que é um par de surrogates', async () => {
    provider.enqueue(reply({ ...VALID, summary: 'Agenda 📚' }));

    expect(await run()).toMatchObject({ ok: true, runId: 1 });
  });

  it('envia e grava a mesma entrada, sem o que o banco recusa', async () => {
    const input = { problem: 'a\0b\ud83d', tags: ['📚', 'c\udcda'] };
    const clean = { problem: 'ab\uFFFD', tags: ['📚', 'c\uFFFD'] };

    await run(null, { ...REQUEST, input });

    expect(provider.requests[0].input).toBe(JSON.stringify(clean));
    expect(rows()[0].input).toEqual(clean);
  });

  it('registra texto, tokens e custo quando o schema lança erro, sem repetir', async () => {
    const throwing = schema.refine(() => {
      throw new TypeError('A agenda é feita em papel.');
    });
    provider.enqueue(reply(VALID, { inputTokens: 1000, outputTokens: 200 }));

    const result = await run(
      { inputPerMtok: 0.3, outputPerMtok: 2.5 },
      { ...REQUEST, schema: throwing },
    );

    expect(result).toMatchObject({ ok: false, reason: 'SAIDA_INVALIDA' });
    expect(rows()).toMatchObject([
      {
        status: 'SAIDA_INVALIDA',
        error: 'O schema lançou um erro (TypeError)',
        rawOutput: JSON.stringify(VALID),
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.0008,
      },
    ]);
  });

  it('para na terceira tentativa e grava as três', async () => {
    provider.enqueue({ text: 'a' }, { text: 'b' }, { text: 'c' });

    expect(await run()).toMatchObject({ ok: false, reason: 'SAIDA_INVALIDA' });
    expect(rows().map((row) => row.attempt)).toEqual([1, 2, 3]);
  });

  it.each(['timeout', 'unavailable'] as const)(
    'tenta de novo depois de %s',
    async (kind) => {
      provider.enqueue(new AiProviderError(kind, 'falhou'), reply(VALID));

      expect(await run()).toMatchObject({ ok: true });
      expect(rows()[0]).toMatchObject({
        status: 'ERRO_PROVEDOR',
        model: 'fake',
        error: 'falhou',
        rawOutput: null,
        costUsd: null,
      });
    },
  );

  it('espera o tempo pedido no 429 antes de repetir', async () => {
    provider.enqueue(new AiProviderError('rate-limit', '429', 5000));
    const service = new AiService(prisma, { provider, prices: null });

    const result = service.run(REQUEST);
    await jest.advanceTimersByTimeAsync(4999);
    expect(provider.requests).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);

    expect(provider.requests).toHaveLength(2);
    await expect(result).resolves.toMatchObject({ ok: true });
  });

  it('não repete na hora quando o 429 pede espera zero', async () => {
    provider.enqueue(new AiProviderError('rate-limit', '429', 0));
    const service = new AiService(prisma, { provider, prices: null });

    const result = service.run(REQUEST);
    await jest.advanceTimersByTimeAsync(999);
    expect(provider.requests).toHaveLength(1);
    await jest.runAllTimersAsync();

    expect(provider.requests).toHaveLength(2);
    await expect(result).resolves.toMatchObject({ ok: true });
  });

  it('devolve o prazo quando a espera do 429 é longa demais', async () => {
    provider.enqueue(new AiProviderError('rate-limit', '429', 60_000));

    expect(await run()).toEqual({
      ok: false,
      reason: 'LIMITE_ATINGIDO',
      retryAfterMs: 60_000,
      runIds: [1],
    });
    expect(provider.requests).toHaveLength(1);
  });

  it('não repete pedido recusado nem resposta bloqueada', async () => {
    provider.enqueue(new AiProviderError('rejected', 'HTTP 403'));
    expect(await run()).toMatchObject({ ok: false, reason: 'ERRO_PROVEDOR' });

    provider.enqueue({ text: '', stopReason: 'blocked', stopDetail: 'SAFETY' });
    expect(await run()).toMatchObject({ ok: false, reason: 'BLOQUEADO' });

    expect(provider.requests).toHaveLength(2);
    expect(rows()[1]).toMatchObject({
      status: 'ERRO_PROVEDOR',
      error: 'Resposta bloqueada pelo provedor (SAFETY)',
    });
  });

  it('não repassa erro inesperado do provedor', async () => {
    jest
      .spyOn(provider, 'generate')
      .mockRejectedValue(new TypeError('detalhe interno'));

    expect(await run()).toMatchObject({ ok: false, reason: 'ERRO_PROVEDOR' });
    expect(rows()[0].error).toBe('Erro inesperado (TypeError)');
  });

  it('descarta o resultado e não repete quando o registro não é gravado', async () => {
    create.mockRejectedValue(new Error('A agenda é feita em papel.'));

    expect(await run()).toEqual({
      ok: false,
      reason: 'REGISTRO_FALHOU',
      runIds: [],
    });
    expect(provider.requests).toHaveLength(1);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(errorLog.mock.calls[0][0]).not.toContain('agenda');
  });

  it('devolve os registros de todas as tentativas também na falha', async () => {
    provider.enqueue({ text: ' ' }, { text: ' ' }, { text: ' ' });

    expect(await run()).toMatchObject({ ok: false, runIds: [1, 2, 3] });
  });
});
