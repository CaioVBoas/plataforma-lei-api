import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EtapaSubmissao, TriageJob } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AiService } from '../ai/ai.service';
import { Notices } from '../notices/notices.service';
import { TriageService } from './triage.service';
import { TriageResult } from './triage.types';
import { TriageQueue } from './triageQueue.service';

const START = new Date('2026-12-29T12:00:00Z');
const MINUTE = 60_000;
const TICK = 15_000;
const LEASE = 2 * MINUTE;
const FIRST_WAIT = MINUTE;

function jobFixture(): TriageJob {
  return {
    id: 9,
    demandId: 4,
    failures: 0,
    invalidOutputs: 0,
    nextAttemptAt: START,
    flaggedAt: null,
  } as unknown as TriageJob;
}

function demandFixture() {
  return {
    id: 4,
    stage: EtapaSubmissao.EM_TRIAGEM,
    description: 'Os livros emprestados somem.',
    affectedAudience: 'Leitores do bairro',
    expectedOutcome: 'Saber quem está com cada livro',
    offers: ['Um computador'],
    triageAnswers: [],
  };
}

function build({
  isAvailable = true,
  config = new ConfigService(),
}: { isAvailable?: boolean; config?: ConfigService } = {}) {
  const prisma = {
    $queryRaw: jest.fn(),
    $transaction: jest.fn((write: (tx: unknown) => unknown): unknown =>
      write(prisma),
    ),
    demand: { findUnique: jest.fn(), count: jest.fn() },
    triageJob: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn(),
    },
  };
  const triage = { triage: jest.fn() };
  const queue = new TriageQueue(
    prisma as unknown as PrismaService,
    triage as unknown as TriageService,
    { isAvailable } as unknown as AiService,
    {} as Notices,
    config,
  );
  return { queue, prisma, triage };
}

describe('TriageQueue (timers e falhas)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: START });
    jest.spyOn(Logger.prototype, 'error').mockReturnValue();
    jest.spyOn(Logger.prototype, 'warn').mockReturnValue();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('acorda a fila a cada tick', async () => {
    const { queue } = build();
    const wake = jest.spyOn(queue, 'wake').mockReturnValue();

    await queue.onModuleInit();
    jest.advanceTimersByTime(TICK);
    jest.advanceTimersByTime(TICK);
    queue.onModuleDestroy();

    expect(wake).toHaveBeenCalledTimes(2);
  });

  it('renova a reserva enquanto a análise dura mais de dois minutos', async () => {
    const { queue, prisma, triage } = build();
    prisma.$queryRaw
      .mockResolvedValueOnce([jobFixture()])
      .mockResolvedValue([]);
    prisma.demand.findUnique.mockResolvedValue(demandFixture());
    let finish: (result: TriageResult) => void = () => {};
    triage.triage.mockReturnValue(
      new Promise<TriageResult>((resolve) => (finish = resolve)),
    );

    const running = queue.runPending();
    await jest.advanceTimersByTimeAsync(3 * MINUTE);

    const renewals = prisma.triageJob.updateMany.mock.calls.map(
      ([args]: [{ data: { nextAttemptAt: Date } }]) => args.data.nextAttemptAt,
    );
    expect(renewals).toHaveLength(6);
    expect(renewals.at(-1)).toEqual(new Date(Date.now() + LEASE));

    finish({ ok: false, step: 'BUSCA', reason: 'ERRO_PROVEDOR' });
    await running;
  });

  it('erro inesperado adia o job em vez de deixá-lo reservado', async () => {
    const { queue, prisma, triage } = build();
    prisma.$queryRaw
      .mockResolvedValueOnce([jobFixture()])
      .mockResolvedValue([]);
    prisma.demand.findUnique.mockResolvedValue(demandFixture());
    triage.triage.mockRejectedValue(new Error('conexão caiu'));

    await queue.runPending();

    expect(prisma.triageJob.updateMany).toHaveBeenCalledWith({
      where: { id: 9 },
      data: {
        failures: 1,
        nextAttemptAt: new Date(START.getTime() + FIRST_WAIT),
      },
    });
  });
  it('falha ao apagar textos na subida não impede a API e registra só o tipo', async () => {
    const { queue, prisma } = build();
    (prisma.$transaction as jest.Mock).mockRejectedValueOnce(
      new TypeError('olga@ong.org'),
    );
    const error = jest.spyOn(Logger.prototype, 'error');

    await expect(queue.onModuleInit()).resolves.toBeUndefined();
    queue.onModuleDestroy();
    await queue.eraseDepartedPartnersRuns();

    expect(error).toHaveBeenCalledWith(
      'Não foi possível apagar textos da triagem de organizações que saíram (TypeError).',
    );
  });

  describe('sem AI_PROVIDER (APP_ENV)', () => {
    const saved = process.env.APP_ENV;
    beforeEach(() => {
      delete process.env.APP_ENV;
    });
    afterEach(() => {
      if (saved === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = saved;
    });

    it.each([
      ['ausente', undefined],
      ['vazio', ''],
      ['production', 'production'],
      ['staging', 'staging'],
      ['Development', 'Development'],
    ])(
      'com APP_ENV %s, espera em análise e não toca na fila',
      async (_label, env) => {
        const { queue, prisma } = build({
          isAvailable: false,
          config: new ConfigService(env === undefined ? {} : { APP_ENV: env }),
        });

        await queue.runPending();
        await queue.runPending();

        const error = jest.spyOn(Logger.prototype, 'error');
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledTimes(1);
        expect(error).toHaveBeenCalledWith(
          expect.stringContaining('AI_PROVIDER'),
        );
      },
    );

    it.each(['development', 'test'])(
      'com APP_ENV %s, sai da análise sem triagem',
      async (env) => {
        const { queue, prisma } = build({
          isAvailable: false,
          config: new ConfigService({ APP_ENV: env }),
        });
        prisma.$queryRaw
          .mockResolvedValueOnce([jobFixture()])
          .mockResolvedValue([]);
        prisma.demand.findUnique.mockResolvedValue(demandFixture());

        await queue.runPending();

        expect(prisma.$queryRaw).toHaveBeenCalled();
        const error = jest.spyOn(Logger.prototype, 'error');
        expect(error).not.toHaveBeenCalledWith(
          expect.stringContaining('AI_PROVIDER'),
        );
      },
    );
  });
});
