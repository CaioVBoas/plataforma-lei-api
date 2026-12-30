import { PrismaClient } from '@prisma/client';
import {
  importCalendars,
  parseCalendars,
  readCalendars,
} from './calendarImport';

const semester = (overrides: Record<string, unknown> = {}) => ({
  semester: '2030.1',
  current: true,
  startsAt: '2030-03-01',
  linkDeadline: '2030-05-01',
  midtermAt: '2030-05-10',
  finalAt: '2030-06-20',
  endsAt: '2030-06-30',
  ...overrides,
});

describe('importação do calendário acadêmico', () => {
  it('lê o arquivo do repositório sem erro', () => {
    expect(
      readCalendars().filter((calendar) => calendar.isCurrent),
    ).toHaveLength(1);
  });

  it('tem 2027.1 como vigente, começando em 01/03/2027 e sem prazos', () => {
    expect(readCalendars().find((calendar) => calendar.isCurrent)).toEqual({
      semester: '2027.1',
      isCurrent: true,
      startsAt: new Date('2027-03-01T00:00:00Z'),
      linkDeadline: null,
      midtermAt: null,
      finalAt: null,
      endsAt: null,
    });
  });

  it.each(['linkDeadline', 'midtermAt', 'finalAt', 'endsAt'])(
    'recusa o semestre em que só falta "%s"',
    (field) => {
      expect(() => parseCalendars([semester({ [field]: undefined })])).toThrow(
        `2030.1: "${field}" deve ser uma data`,
      );
    },
  );

  it('grava o dia à meia-noite UTC', () => {
    const [calendar] = parseCalendars([semester()]);

    expect(calendar).toMatchObject({
      semester: '2030.1',
      isCurrent: true,
      startsAt: new Date('2030-03-01T00:00:00Z'),
      endsAt: new Date('2030-06-30T00:00:00Z'),
    });
  });

  it.each([
    [
      'prazo de vínculo antes do início',
      [semester({ linkDeadline: '2030-02-01' })],
      '2030.1: "linkDeadline" (2030-02-01) vem antes de "startsAt" (2030-03-01).',
    ],
    [
      'fim antes da entrega final',
      [semester({ endsAt: '2030-06-01' })],
      '2030.1: "endsAt" (2030-06-01) vem antes de "finalAt" (2030-06-20).',
    ],
    [
      'dia que não existe',
      [semester({ midtermAt: '2030-02-30' })],
      '2030.1: "midtermAt" deve ser uma data AAAA-MM-DD válida (veio "2030-02-30").',
    ],
    [
      'data faltando',
      [semester({ finalAt: undefined })],
      '2030.1: "finalAt" deve ser uma data AAAA-MM-DD válida (veio undefined).',
    ],
    [
      'semestre mal escrito',
      [semester({ semester: '2030' })],
      'Item 1: "semester" deve ser como 2027.1 (veio "2030").',
    ],
    [
      'semestre repetido',
      [semester(), semester({ current: false })],
      'O semestre 2030.1 aparece mais de uma vez.',
    ],
    ['nenhum vigente', [semester({ current: false })], 'marcados: nenhum'],
    [
      'dois vigentes',
      [semester(), semester({ semester: '2030.2' })],
      'marcados: 2030.1, 2030.2',
    ],
    ['lista vazia', [], 'precisa ser uma lista de semestres'],
  ])('recusa %s', (_, content, message) => {
    expect(() => parseCalendars(content)).toThrow(message);
  });

  it('atualiza por semestre e deixa só o do arquivo como vigente', async () => {
    const prisma = {
      academicCalendar: { updateMany: jest.fn(), upsert: jest.fn() },
      $transaction: jest.fn(),
    };
    const calendars = parseCalendars([
      semester({ semester: '2029.2', current: false }),
      semester(),
    ]);

    await importCalendars(prisma as unknown as PrismaClient, calendars);

    expect(prisma.academicCalendar.updateMany).toHaveBeenCalledWith({
      where: { isCurrent: true, semester: { not: '2030.1' } },
      data: { isCurrent: false },
    });
    expect(prisma.academicCalendar.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.academicCalendar.upsert).toHaveBeenLastCalledWith({
      where: { semester: '2030.1' },
      create: calendars[1],
      update: calendars[1],
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
