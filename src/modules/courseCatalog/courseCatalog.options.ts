import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CatalogProgram, PROGRAMS, Program } from './courseCatalog.import';

export interface CatalogOption {
  key: string;
  code: string | null;
  name: string;
  programs: Program[];
}

export function toCatalogOption(row: {
  key: string;
  code: string | null;
  name: string;
  programs: unknown;
}): CatalogOption {
  return {
    key: row.key,
    code: row.code,
    name: row.name,
    programs: programsOf(row.programs as CatalogProgram[]),
  };
}

/** Cursos em que a cadeira aparece, na ordem de `PROGRAMS`. */
export function programsOf(programs: CatalogProgram[]): Program[] {
  const found = new Set(programs.map((entry) => entry.program));
  return PROGRAMS.filter((program) => found.has(program));
}

/**
 * Chaves escolhidas no cadastro viram ids na mesma transação da conta. Chave
 * que sumiu do catálogo recusa o cadastro inteiro, para ninguém ficar com
 * uma escolha pela metade.
 */
export async function catalogIdsOf(
  db: Prisma.TransactionClient,
  keys: string[],
): Promise<number[]> {
  const rows = await db.catalogCourse.findMany({
    where: { key: { in: keys } },
    select: { id: true },
  });
  if (rows.length !== new Set(keys).size) {
    throw new BadRequestException(
      'Uma das cadeiras escolhidas não está mais no catálogo. Escolha de novo.',
    );
  }
  return rows.map((row) => row.id);
}
