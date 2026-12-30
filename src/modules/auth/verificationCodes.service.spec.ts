import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { fakeVerificationCodes } from '../../../test/support/fakeVerificationCodes';
import { PrismaService } from '../../database/prisma.service';
import { VerificationCodesService } from './verificationCodes.service';

const EMAIL = 'paola@cin.ufpe.br';
const MINUTE = 60_000;

describe('VerificationCodesService', () => {
  let table: ReturnType<typeof fakeVerificationCodes>;
  let service: VerificationCodesService;
  let secret: string;

  const create = () =>
    new VerificationCodesService(
      { verificationCode: table } as unknown as PrismaService,
      { get: () => secret } as unknown as ConfigService,
    );

  const issue = (email = EMAIL) =>
    service.issue('senha', 'docente', email, () => Promise.resolve());

  const consume = (code: string, email = EMAIL) =>
    service.consume('senha', 'docente', email, code);

  const wrongFor = (code: string) => (code === '111111' ? '222222' : '111111');

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2027-03-01T12:00:00Z') });
    table = fakeVerificationCodes();
    secret = 'segredo-de-teste';
    service = create();
  });

  afterEach(() => jest.useRealTimers());

  it('guarda o e-mail em minúsculas e nunca o código em claro', async () => {
    const code = await issue('  Paola@CIn.ufpe.br ');

    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].email).toBe(EMAIL);
    expect(JSON.stringify(table.rows)).not.toContain(`"${code}"`);
    expect(table.rows[0].codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(table.rows[0].codeHash).not.toBe(
      createHash('sha256').update(code).digest('hex'),
    );
  });

  it('não aceita o código depois que o segredo muda', async () => {
    const code = await issue();
    secret = 'outro-segredo';

    await expect(consume(code)).rejects.toThrow('Código incorreto.');
  });

  it('não aceita o hash copiado para outro e-mail', async () => {
    const code = await issue();
    table.rows[0].email = 'outra@cin.ufpe.br';

    await expect(consume(code, 'outra@cin.ufpe.br')).rejects.toThrow(
      'Código incorreto.',
    );
  });

  it('vale uma vez só', async () => {
    const code = await issue();
    await consume(code);

    await expect(consume(code)).rejects.toThrow('Peça um código primeiro.');
  });

  it('recusa quem não conseguiu apagar a linha, gasta por outro pedido', async () => {
    const code = await issue();
    jest.spyOn(table, 'deleteMany').mockResolvedValueOnce({ count: 0 });

    await expect(consume(code)).rejects.toThrow('Peça um código primeiro.');
  });

  it('vence depois de 10 minutos', async () => {
    const code = await issue();
    jest.advanceTimersByTime(10 * MINUTE + 1);

    await expect(consume(code)).rejects.toThrow('O código venceu.');
  });

  it('bloqueia depois de 5 erros, mesmo com o código certo', async () => {
    const code = await issue();
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(consume(wrongFor(code))).rejects.toThrow(
        'Código incorreto.',
      );
    }

    await expect(consume(code)).rejects.toThrow('Muitas tentativas.');
  });

  it('diz quanto falta para pedir outro e libera depois de 30 segundos', async () => {
    await issue();
    jest.advanceTimersByTime(12_000);

    await expect(issue()).rejects.toThrow(
      'Espere 18 segundos para pedir outro código.',
    );
    jest.advanceTimersByTime(18_000);
    await expect(issue()).resolves.toMatch(/^\d{6}$/);
  });

  it('o envio novo zera as tentativas', async () => {
    const first = await issue();
    await expect(consume(wrongFor(first))).rejects.toThrow();
    jest.advanceTimersByTime(30_000);
    await issue();

    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].attempts).toBe(0);
  });

  it('apaga o código quando a entrega falha', async () => {
    await expect(
      service.issue('senha', 'docente', EMAIL, () =>
        Promise.reject(new Error('smtp fora')),
      ),
    ).rejects.toThrow('smtp fora');

    expect(table.rows).toHaveLength(0);
  });

  it('a falha de um envio atrasado não apaga o código do envio seguinte', async () => {
    let fail: (error: Error) => void = () => undefined;
    const slow = service.issue(
      'senha',
      'docente',
      EMAIL,
      () => new Promise((_, reject) => (fail = reject)),
    );
    await jest.advanceTimersByTimeAsync(30_000);
    const code = await issue();
    fail(new Error('smtp fora'));
    await expect(slow).rejects.toThrow('smtp fora');

    await expect(consume(code)).resolves.toBeUndefined();
  });

  it('a cada envio apaga os vencidos há mais de um dia, e só eles', async () => {
    await issue('velho@cin.ufpe.br');
    jest.advanceTimersByTime(60 * MINUTE);
    await issue('recente@cin.ufpe.br');
    jest.advanceTimersByTime(23 * 60 * MINUTE + 11 * MINUTE);
    await issue();

    expect(table.rows.map((row) => row.email)).toEqual([
      'recente@cin.ufpe.br',
      EMAIL,
    ]);
  });

  it('discard apaga todos os códigos do e-mail, e só dele', async () => {
    await issue();
    await service.issue('cadastro', 'organizacao', EMAIL, () =>
      Promise.resolve(),
    );
    await issue('outra@ufpe.br');

    await service.discard(
      { verificationCode: table } as never,
      'Paola@CIn.ufpe.br',
    );

    expect(table.rows.map((row) => row.email)).toEqual(['outra@ufpe.br']);
  });
});
