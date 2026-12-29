import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import {
  MATCH_WAIT_MS,
  MAX_ATTEMPTS,
  NoticeDispatcher,
} from './noticeDispatcher.service';
import { Notices } from './notices.service';

const NOW = new Date('2026-12-28T12:00:00Z');
const after = (ms: number) => new Date(NOW.getTime() + ms);

const notice = (changes: object = {}) => ({
  id: 7,
  kind: 'proposal_received',
  userId: 3,
  payload: { title: 'Fila <da> escola', path: '/organizacao/demandas/1' },
  attempts: 1,
  createdAt: NOW,
  ...changes,
});

describe('NoticeDispatcher', () => {
  const prisma = {
    $queryRaw: jest.fn(),
    user: { findUnique: jest.fn() },
    emailNotice: {
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const sender = { send: jest.fn() };
  const notices = {
    enabled: true,
    standing: jest.fn(),
    overdueSteps: jest.fn(),
    purge: jest.fn(),
  };
  let dispatcher: NoticeDispatcher;

  const queue = (...rows: object[]) => {
    for (const row of rows) prisma.$queryRaw.mockResolvedValueOnce([row]);
    prisma.$queryRaw.mockResolvedValueOnce([]);
  };
  const run = () => dispatcher.sendPending(() => NOW);
  const expectUpdate = (data: object) =>
    expect(prisma.emailNotice.updateMany.mock.calls).toEqual([
      [{ where: { id: 7 }, data }],
    ]);

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.user.findUnique.mockResolvedValue({ email: 'olga@ong.org' });
    notices.standing.mockResolvedValue('valid');
    dispatcher = new NoticeDispatcher(
      prisma as unknown as PrismaService,
      sender,
      notices as unknown as Notices,
      new ConfigService({
        FRONTEND_URL: 'https://plei.test/, http://localhost:8080',
      }),
    );
  });

  it('envia para o e-mail atual da conta, com o texto escapado e o link', async () => {
    queue(notice());

    await run();

    expect(sender.send).toHaveBeenCalledTimes(1);
    const [mail] = sender.send.mock.calls[0] as [
      { to: string; html: string; text: string },
    ];
    expect(mail.to).toBe('olga@ong.org');
    expect(mail.html).toContain('Fila &lt;da&gt; escola');
    expect(mail.html).not.toContain('<da>');
    expect(mail.text).toContain('https://plei.test/organizacao/demandas/1');
    expectUpdate({ sentAt: NOW });
  });

  it('registra no log só o nome e os códigos do erro de envio', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockReturnValue();
    queue(notice());
    sender.send.mockRejectedValue(
      Object.assign(new Error('recusado para olga@ong.org'), {
        code: 'EENVELOPE',
        responseCode: 550,
      }),
    );

    await run();
    const logged = warn.mock.calls.map((args) => args.join(' ')).join('\n');
    warn.mockRestore();

    expect(logged).toContain('Error, código EENVELOPE, resposta 550');
    expect(logged).not.toContain('olga@ong.org');
  });

  it('registra no log só o nome do erro da rotina de avisos', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockReturnValue();
    notices.purge.mockRejectedValue(new TypeError('olga@ong.org'));

    await dispatcher.tick(NOW);

    expect(error).toHaveBeenCalledWith('Falha na rotina de avisos: TypeError');
    error.mockRestore();
  });

  it.each([
    [1, 60_000],
    [2, 5 * 60_000],
    [4, 120 * 60_000],
    [30, 120 * 60_000],
  ])('na falha %i espera %i ms', async (attempts, wait) => {
    queue(notice({ attempts }));
    sender.send.mockRejectedValue(new Error('smtp'));

    await run();

    expectUpdate({ nextAttemptAt: after(wait) });
  });

  it('desiste na última tentativa', async () => {
    queue(notice({ attempts: MAX_ATTEMPTS }));
    sender.send.mockRejectedValue(new Error('smtp'));

    await run();

    expectUpdate({ failedAt: NOW });
  });

  it.each([
    ['velho demais', { createdAt: after(-49 * 60 * 60 * 1000) }],
    ['preso depois da última tentativa', { attempts: MAX_ATTEMPTS + 1 }],
  ])('não envia aviso %s', async (_case, changes) => {
    queue(notice(changes));

    await run();

    expect(sender.send).not.toHaveBeenCalled();
    expectUpdate({ failedAt: NOW });
  });

  it.each([null, { email: 'excluido+3+1@deleted.local' }])(
    'tira da fila os avisos de conta excluída (%p)',
    async (user) => {
      queue(notice());
      prisma.user.findUnique.mockResolvedValue(user);

      await run();

      expect(sender.send).not.toHaveBeenCalled();
      expect(prisma.emailNotice.deleteMany).toHaveBeenCalledWith({
        where: { userId: 3 },
      });
    },
  );

  it('não envia o que deixou de valer', async () => {
    queue(notice({ kind: 'step_overdue' }));
    notices.standing.mockResolvedValue('stale');

    await run();

    expect(sender.send).not.toHaveBeenCalled();
    expect(prisma.emailNotice.deleteMany).toHaveBeenCalledWith({
      where: { id: 7 },
    });
  });

  it('com o match sendo refeito, espera sem gastar a tentativa', async () => {
    queue(notice({ kind: 'automatic_invitation', attempts: 3 }));
    notices.standing.mockResolvedValue('recalculating');

    await run();

    expect(sender.send).not.toHaveBeenCalled();
    expect(prisma.emailNotice.deleteMany).not.toHaveBeenCalled();
    expectUpdate({
      attempts: { decrement: 1 },
      nextAttemptAt: after(MATCH_WAIT_MS),
    });
  });

  it('procura etapas atrasadas uma vez por dia de Recife', async () => {
    prisma.$queryRaw.mockResolvedValue([]);

    await dispatcher.tick(new Date('2026-12-28T12:00:00Z'));
    // 02h de 29/12 em UTC ainda é dia 28 em Recife.
    await dispatcher.tick(new Date('2026-12-29T02:00:00Z'));
    expect(notices.overdueSteps).toHaveBeenCalledTimes(1);

    await dispatcher.tick(new Date('2026-12-29T03:00:00Z'));
    expect(notices.overdueSteps).toHaveBeenCalledTimes(2);
    expect(notices.purge).toHaveBeenCalledTimes(2);
  });
});
