import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';

export const CALENDARS_FILE = 'prisma/data/academicCalendars.json';

/** Na ordem em que as datas têm de acontecer dentro do semestre. */
const DEADLINE_FIELDS = [
  'linkDeadline',
  'midtermAt',
  'finalAt',
  'endsAt',
] as const;

type DeadlineField = (typeof DEADLINE_FIELDS)[number];

export type SemesterDates = Record<DeadlineField, Date | null> & {
  semester: string;
  startsAt: Date;
  isCurrent: boolean;
};

/** Confere o arquivo inteiro antes de qualquer gravação. */
export function parseCalendars(content: unknown): SemesterDates[] {
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error('O calendário precisa ser uma lista de semestres.');
  }

  const calendars = content.map(parseSemester);

  const semesters = calendars.map((calendar) => calendar.semester);
  const repeated = semesters.find(
    (semester, i) => semesters.indexOf(semester) !== i,
  );
  if (repeated) {
    throw new Error(`O semestre ${repeated} aparece mais de uma vez.`);
  }

  const current = calendars.filter((calendar) => calendar.isCurrent);
  if (current.length !== 1) {
    const found = current.map((calendar) => calendar.semester).join(', ');
    throw new Error(
      `Marque exatamente um semestre com "current": true (marcados: ${found || 'nenhum'}).`,
    );
  }

  return calendars;
}

function parseSemester(entry: unknown, index: number): SemesterDates {
  const fields = (entry ?? {}) as Record<string, unknown>;
  const { semester } = fields;
  if (typeof semester !== 'string' || !/^\d{4}\.[12]$/.test(semester)) {
    throw new Error(
      `Item ${index + 1}: "semester" deve ser como 2027.1 (veio ${JSON.stringify(semester)}).`,
    );
  }

  const startsAt = parseDay(fields.startsAt, `${semester}: "startsAt"`);
  // Sem nenhuma das quatro, cada turma define as suas
  const omitted = DEADLINE_FIELDS.every((field) => fields[field] === undefined);
  const dates = {} as Record<DeadlineField, Date | null>;
  let previous: { field: string; date: Date } = {
    field: 'startsAt',
    date: startsAt,
  };
  for (const field of DEADLINE_FIELDS) {
    if (omitted) {
      dates[field] = null;
      continue;
    }
    const date = parseDay(fields[field], `${semester}: "${field}"`);
    if (date < previous.date) {
      throw new Error(
        `${semester}: "${field}" (${String(fields[field])}) vem antes de "${previous.field}" (${String(fields[previous.field])}).`,
      );
    }
    dates[field] = date;
    previous = { field, date };
  }

  return { semester, isCurrent: fields.current === true, startsAt, ...dates };
}

/** Os dias são gravados à meia-noite UTC, como a API os lê. */
function parseDay(value: unknown, where: string): Date {
  const date = new Date(`${String(value)}T00:00:00Z`);
  // A ida e volta recusa o que o `Date` aceitaria corrigindo, como 30/02.
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error(
      `${where} deve ser uma data AAAA-MM-DD válida (veio ${JSON.stringify(value)}).`,
    );
  }
  return date;
}

export function readCalendars(path = CALENDARS_FILE): SemesterDates[] {
  return parseCalendars(JSON.parse(readFileSync(path, 'utf8')));
}

/**
 * Grava os semestres do arquivo, um por `semester`. Só mexe no calendário: as
 * etapas de projetos que já existem guardam as datas com que nasceram.
 */
export async function importCalendars(
  prisma: PrismaClient,
  calendars: SemesterDates[],
): Promise<void> {
  const current = calendars.find((calendar) => calendar.isCurrent);

  await prisma.$transaction([
    // Inclui o que está no banco e saiu do arquivo.
    prisma.academicCalendar.updateMany({
      where: { isCurrent: true, semester: { not: current?.semester } },
      data: { isCurrent: false },
    }),
    ...calendars.map((calendar) =>
      prisma.academicCalendar.upsert({
        where: { semester: calendar.semester },
        create: calendar,
        update: calendar,
      }),
    ),
  ]);
}
