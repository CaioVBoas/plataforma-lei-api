import { Prisma } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { assertNotPaused, requireOpenSemester } from './projects.workflow';

describe('requireOpenSemester', () => {
  const calendar = { linkDeadline: new Date('2026-11-20T00:00:00Z') };
  const tx = {
    academicCalendar: { findUnique: () => Promise.resolve(calendar) },
  } as unknown as Prisma.TransactionClient;
  const at = (now: string) => requireOpenSemester(tx, '2026.2', new Date(now));

  it('aceita até o fim do dia do prazo, em Recife', async () => {
    await expect(at('2026-11-20T03:30:00Z')).resolves.toBe(calendar);
    await expect(at('2026-11-21T00:30:00Z')).resolves.toBe(calendar);
  });

  it('recusa a partir da meia-noite seguinte', async () => {
    await expect(at('2026-11-21T03:30:00Z')).rejects.toThrow(/prazo/);
  });
});

describe('assertNotPaused', () => {
  it('deixa mexer no projeto que não está pausado', () => {
    expect(() => assertNotPaused({ pausedAt: null })).not.toThrow();
  });

  it('recusa com 422 o projeto pausado', () => {
    const attempt = () => assertNotPaused({ pausedAt: new Date() });

    expect(attempt).toThrow(BusinessRuleException);
    expect(attempt).toThrow(
      'Este projeto está pausado e não pode ser alterado.',
    );
  });
});
