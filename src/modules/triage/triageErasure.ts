import { Prisma } from '@prisma/client';
import { LINKED_PROJECT } from '../projects/projects.rules';

/**
 * Para a organização que exclui a conta: tira as demandas dela da fila e apaga
 * o que a triagem guardou de texto. Chame com a organização travada.
 */
export async function eraseTriageOfPartner(
  tx: Prisma.TransactionClient,
  partnerId: number,
): Promise<void> {
  await tx.triageJob.deleteMany({ where: { demand: { partnerId } } });
  // Com turma aceita, o docente já leu as perguntas: ficam, como as respostas
  const unread = {
    partnerId,
    projects: { none: LINKED_PROJECT },
  } satisfies Prisma.DemandWhereInput;
  await tx.triageAnswer.deleteMany({ where: { demand: unread } });
  await tx.demand.updateMany({ where: unread, data: { reviewNote: null } });
  await eraseTriageRunTexts(tx, { demand: { partnerId } });
}

/** Fica o registro da chamada (modelo, tokens, custo), sem o que foi escrito. */
export async function eraseTriageRunTexts(
  tx: Prisma.TransactionClient,
  where: Prisma.AiRunWhereInput,
): Promise<void> {
  await tx.aiRun.updateMany({
    where: { ...where, kind: 'TRIAGEM' },
    data: { input: {}, output: Prisma.DbNull, rawOutput: null, error: null },
  });
}
