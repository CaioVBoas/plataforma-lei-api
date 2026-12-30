import { readFileSync } from 'node:fs';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  CatalogEntry,
  importCourseCatalog,
  KINDS,
  PROGRAMS,
} from './courseCatalog.import';

const catalog = JSON.parse(
  readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
) as CatalogEntry[];

function fakePrisma() {
  type Row = Record<string, unknown>;
  type Upsert = { where: { key: string }; update: Row; create: Row };
  const rows = new Map<string, Row>();
  const upsert = jest.fn(({ where, update, create }: Upsert) => {
    const current = rows.get(where.key);
    rows.set(where.key, current ? { ...current, ...update } : create);
    return Promise.resolve();
  });
  const prisma = {
    catalogCourse: { upsert },
    $transaction: (queries: Promise<void>[]) => Promise.all(queries),
  } as unknown as PrismaClient;
  return { prisma, rows, upsert };
}

const sample: CatalogEntry = {
  key: 'banco-de-dados',
  code: null,
  name: 'Banco de Dados',
  workloadHours: 60,
  syllabus: 'Modelagem de dados',
  syllabusVariants: null,
  content: 'Modelo relacional',
  contentVariants: null,
  programs: [
    {
      program: 'CC',
      period: 3,
      kind: 'obrigatoria',
      theoryHours: 60,
      practiceHours: null,
      prerequisites: null,
      corequisites: null,
      page: 174,
    },
  ],
  source: { program: 'CC', page: 174 },
};

describe('importCourseCatalog', () => {
  it('não duplica cadeiras quando roda de novo', async () => {
    const { prisma, rows } = fakePrisma();

    await importCourseCatalog(prisma, catalog);
    const first = new Map(rows);
    await importCourseCatalog(prisma, catalog);

    expect(rows.size).toBe(catalog.length);
    expect(rows).toEqual(first);
  });

  it('atualiza a cadeira existente pela key', async () => {
    const { prisma, rows } = fakePrisma();

    await importCourseCatalog(prisma, [sample]);
    await importCourseCatalog(prisma, [{ ...sample, code: 'CIN0137' }]);

    expect(rows.size).toBe(1);
    expect(rows.get(sample.key)).toMatchObject({
      code: 'CIN0137',
      syllabusVariants: Prisma.DbNull,
      content: 'Modelo relacional',
      contentVariants: Prisma.DbNull,
      sourcePage: 174,
    });
  });

  it.each([
    ['key repetida', [sample, sample]],
    [
      'código repetido',
      [
        { ...sample, code: 'CIN0137' },
        { ...sample, key: 'outra', code: 'CIN0137' },
      ],
    ],
    ['nome vazio', [{ ...sample, name: '' }]],
    ['carga horária zerada', [{ ...sample, workloadHours: 0 }]],
    ['cadeira sem curso', [{ ...sample, programs: [] }]],
  ])('não grava nada com %s', async (_, entries) => {
    const { prisma, upsert } = fakePrisma();

    await expect(importCourseCatalog(prisma, entries)).rejects.toThrow(
      'Catálogo inválido',
    );
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('courseCatalog.json', () => {
  const programEntries = catalog.flatMap((entry) =>
    entry.programs.map((program) => ({ entry, ...program })),
  );

  it('tem key e código únicos', () => {
    const keys = catalog.map((entry) => entry.key);
    const codes = catalog.flatMap((entry) => entry.code ?? []);

    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('tem os campos obrigatórios e nenhuma string vazia', () => {
    for (const entry of catalog) {
      expect(entry.key).toMatch(/^[a-z0-9-]+$/);
      expect(entry.name.trim()).not.toBe('');
      expect(entry.programs.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(catalog)).not.toContain('""');
  });

  it.each([
    ['syllabus', 'syllabusVariants'],
    ['content', 'contentVariants'],
  ] as const)('traz %s único ou em variantes, nunca os dois', (text, list) => {
    for (const entry of catalog) {
      const variants = entry[list];
      if (!variants) {
        expect([entry.key, entry[text]]).toEqual([
          entry.key,
          expect.any(String),
        ]);
        continue;
      }
      expect([entry.key, entry[text]]).toEqual([entry.key, null]);
      expect(variants.length).toBeGreaterThan(1);
      expect(variants.flatMap((v) => v.programs).sort()).toEqual(
        entry.programs.map((p) => p.program).sort(),
      );
    }
  });

  it('tem carga horária plausível e que fecha com teórica e prática', () => {
    for (const { entry, theoryHours, practiceHours } of programEntries) {
      expect(entry.workloadHours).toBeGreaterThanOrEqual(30);
      expect(entry.workloadHours).toBeLessThanOrEqual(180);
      expect(entry.workloadHours % 15).toBe(0);
      expect([entry.key, (theoryHours ?? 0) + (practiceHours ?? 0)]).toEqual([
        entry.key,
        entry.workloadHours,
      ]);
    }
  });

  it('tem curso, tipo, período e página válidos', () => {
    for (const { entry, program, kind, period, page } of programEntries) {
      expect(PROGRAMS).toContain(program);
      expect([...KINDS, null]).toContain(kind);
      expect(page).toBeGreaterThan(0);
      if (period !== null) {
        expect(period).toBeGreaterThanOrEqual(1);
        expect(period).toBeLessThanOrEqual(10);
      }
      expect(entry.programs.filter((p) => p.program === program)).toHaveLength(
        1,
      );
    }
    for (const { source, programs } of catalog) {
      expect(programs).toContainEqual(expect.objectContaining(source));
    }
  });

  it('tem as quantidades de cada PPC', () => {
    const count = (program: string) =>
      programEntries.filter((p) => p.program === program).length;

    expect(PROGRAMS.map(count)).toEqual([101, 147, 56, 72]);
  });
});
