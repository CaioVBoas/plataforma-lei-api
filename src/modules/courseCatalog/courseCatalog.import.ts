import { Prisma, PrismaClient } from '@prisma/client';

export const PROGRAMS = ['CC', 'EC', 'SI', 'IA'] as const;
export const KINDS = ['obrigatoria', 'eletiva'] as const;

export type Program = (typeof PROGRAMS)[number];

export interface CatalogProgram {
  program: Program;
  period: number | null;
  kind: (typeof KINDS)[number] | null;
  theoryHours: number | null;
  practiceHours: number | null;
  prerequisites: string | null;
  corequisites: string | null;
  page: number;
}

export interface SyllabusVariant {
  programs: Program[];
  syllabus: string | null;
}

export interface ContentVariant {
  programs: Program[];
  content: string | null;
}

export interface CatalogCourse {
  key: string;
  name: string;
  workloadHours: number;
  syllabus: string | null;
  syllabusVariants: SyllabusVariant[] | null;
  content: string | null;
  contentVariants: ContentVariant[] | null;
  programs: CatalogProgram[];
}

export interface CatalogEntry extends CatalogCourse {
  code: string | null;
  source: { program: Program; page: number };
}

export async function importCourseCatalog(
  prisma: PrismaClient,
  entries: CatalogEntry[],
): Promise<number> {
  assertImportable(entries);

  await prisma.$transaction(
    entries.map((entry) => {
      const data = {
        code: entry.code,
        name: entry.name,
        workloadHours: entry.workloadHours,
        syllabus: entry.syllabus,
        syllabusVariants: jsonOrNull(entry.syllabusVariants),
        content: entry.content,
        contentVariants: jsonOrNull(entry.contentVariants),
        programs: entry.programs as unknown as Prisma.InputJsonValue,
        sourceProgram: entry.source.program,
        sourcePage: entry.source.page,
      };
      return prisma.catalogCourse.upsert({
        where: { key: entry.key },
        update: data,
        create: { key: entry.key, ...data },
      });
    }),
  );

  return entries.length;
}

// O Prisma recusa null puro numa coluna Json: a coluna vazia é DbNull
function jsonOrNull(variants: SyllabusVariant[] | ContentVariant[] | null) {
  return variants
    ? (variants as unknown as Prisma.InputJsonValue)
    : Prisma.DbNull;
}

// Barra o arquivo inteiro antes da primeira escrita, com a cadeira no erro.
function assertImportable(entries: CatalogEntry[]): void {
  const keys = new Set<string>();
  const codes = new Set<string>();

  for (const entry of entries) {
    const fail = (reason: string) => {
      throw new Error(`Catálogo inválido em "${entry.key}": ${reason}`);
    };

    if (!entry.key || !entry.name) fail('sem key ou name');
    if (!Number.isInteger(entry.workloadHours) || entry.workloadHours <= 0) {
      fail('carga horária ausente');
    }
    if (!entry.programs.length) fail('sem curso');
    if (keys.has(entry.key)) fail('key repetida');
    keys.add(entry.key);
    if (entry.code !== null) {
      if (codes.has(entry.code)) fail(`código ${entry.code} repetido`);
      codes.add(entry.code);
    }
  }
}
