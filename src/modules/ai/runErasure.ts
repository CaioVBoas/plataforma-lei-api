import { Prisma, TipoExecucaoIa } from '@prisma/client';

/** Fica o registro da chamada (modelo, tokens, custo), sem o que foi escrito. */
export async function eraseRunTexts(
  tx: Prisma.TransactionClient,
  where: Prisma.AiRunWhereInput,
  kinds: TipoExecucaoIa[],
): Promise<void> {
  await tx.aiRun.updateMany({
    where: { AND: [where, { kind: { in: kinds } }] },
    data: { input: {}, output: Prisma.DbNull, rawOutput: null, error: null },
  });
}
