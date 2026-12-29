import 'dotenv/config';
import { recifeDay, recifeTime } from '../common/utils/recifeDay';
import { PrismaService } from '../database/prisma.service';
import { listFlagged, retryFlagged } from '../modules/triage/flaggedTriage';

async function main() {
  const [id] = process.argv.slice(2);
  const demandId = Number(id);
  if (id !== undefined && (!Number.isInteger(demandId) || demandId <= 0)) {
    throw new Error('Uso: npm run triage:queue [-- <id da demanda>]');
  }

  const prisma = new PrismaService();
  try {
    if (id === undefined) {
      const flagged = await listFlagged(prisma);
      console.log(
        flagged.length
          ? flagged
              .map(
                ({ demandId, flaggedAt }) =>
                  `Demanda ${demandId}, parada desde ${recifeDay(flaggedAt!)} às ${recifeTime(flaggedAt!)} (Recife)`,
              )
              .join('\n')
          : 'Nenhuma demanda parada na triagem.',
      );
    } else if (await retryFlagged(prisma, demandId)) {
      console.log(`Demanda ${demandId} de volta à fila.`);
    } else {
      throw new Error(`A demanda ${demandId} não está parada na triagem.`);
    }
  } finally {
    await prisma.onModuleDestroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
