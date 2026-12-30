import { Prisma } from '@prisma/client';
import { requireOpenSemester } from './projects.workflow';

describe('requireOpenSemester', () => {
  const calendar = {
    startsAt: new Date('2026-08-03T00:00:00Z'),
    linkDeadline: new Date('2026-11-20T00:00:00Z'),
    midtermAt: new Date('2026-11-27T00:00:00Z'),
    finalAt: new Date('2026-12-11T00:00:00Z'),
    endsAt: new Date('2026-12-18T00:00:00Z'),
  };
  const course = {
    semester: '2026.2',
    linkDeadline: null,
    midtermAt: null,
    finalAt: null,
    endsAt: null,
  };
  const tx = {
    academicCalendar: { findUnique: () => Promise.resolve(calendar) },
  } as unknown as Prisma.TransactionClient;
  const at = (now: string, change: object = {}) =>
    requireOpenSemester(tx, { ...course, ...change }, new Date(now));

  it('aceita até o fim do dia do prazo, em Recife', async () => {
    await expect(at('2026-11-20T03:30:00Z')).resolves.toEqual(calendar);
    await expect(at('2026-11-21T00:30:00Z')).resolves.toEqual(calendar);
  });

  it('recusa a partir da meia-noite seguinte', async () => {
    await expect(at('2026-11-21T03:30:00Z')).rejects.toThrow(/prazo/);
  });

  it('conta o prazo da turma quando ela tem o seu', async () => {
    const linkDeadline = new Date('2026-11-25T00:00:00Z');

    await expect(
      at('2026-11-21T03:30:00Z', { linkDeadline }),
    ).resolves.toMatchObject({ linkDeadline });
  });
});
