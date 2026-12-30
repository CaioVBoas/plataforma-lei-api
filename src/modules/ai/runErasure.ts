import { Prisma, TipoExecucaoIa } from '@prisma/client';
import { ACTIVE_TEACHER } from '../matchmaking/matchScope';

/** Execução já apagada fica com a entrada vazia. */
const WITH_TEXT = {
  NOT: { input: { equals: {} } },
} satisfies Prisma.AiRunWhereInput;

/**
 * Organização que saiu: sem conta e com a data da exclusão. A pré-cadastrada
 * pelo L.E.I. tem conta nula, mas não saiu, então fica de fora.
 */
const DEPARTED_PARTNER = {
  userId: null,
  accountDeletedAt: { not: null },
} satisfies Prisma.PartnerWhereInput;

/** Fica o registro da chamada (modelo, tokens, custo), sem o que foi escrito. */
export async function eraseRunTexts(
  tx: Prisma.TransactionClient,
  where: Prisma.AiRunWhereInput,
  kinds: TipoExecucaoIa[],
): Promise<void> {
  await tx.aiRun.updateMany({
    where: { AND: [where, { kind: { in: kinds } }, WITH_TEXT] },
    data: { input: {}, output: Prisma.DbNull, rawOutput: null, error: null },
  });
}

/** Tudo o que sobrou de organização e de docente que saíram. */
export async function eraseRunTextsOfDeparted(
  db: Prisma.TransactionClient,
): Promise<void> {
  await eraseRunTexts(db, { demand: { partner: DEPARTED_PARTNER } }, [
    'TRIAGEM',
    'MATCH',
    'TRADUCAO',
  ]);

  // `professorId` não é relação: o docente que saiu pode estar anonimizado ou
  // nem ter mais cadastro. Saiu quem não está entre os ativos.
  const written = await db.aiRun.findMany({
    where: { professorId: { not: null }, ...WITH_TEXT },
    distinct: ['professorId'],
    select: { professorId: true },
  });
  const ids = written.map(({ professorId }) => professorId!);
  const active = await db.professor.findMany({
    where: { id: { in: ids }, ...ACTIVE_TEACHER },
    select: { id: true },
  });
  const activeIds = new Set(active.map(({ id }) => id));
  await eraseRunTexts(
    db,
    { professorId: { in: ids.filter((id) => !activeIds.has(id)) } },
    ['MATCH'],
  );

  // A versão técnica não guarda o docente. Só dá para atribuir a quem saiu
  // quando todas as perguntas da demanda são de quem saiu.
  await eraseRunTexts(
    db,
    {
      demand: {
        questions: { some: {}, every: { teacher: { NOT: ACTIVE_TEACHER } } },
      },
    },
    ['TRADUCAO'],
  );
}
