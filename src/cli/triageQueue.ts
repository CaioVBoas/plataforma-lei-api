import 'dotenv/config';
import { recifeDay, recifeTime } from '../common/utils/recifeDay';
import { PrismaService } from '../database/prisma.service';
import {
  listFlagged,
  listWaitingTooLong,
  retryTriage,
  WaitingTriage,
} from '../modules/triage/flaggedTriage';

function formatWaiting({
  demandId,
  submittedAt,
  failures,
  lastRunStatus,
}: WaitingTriage): string {
  const sent = submittedAt
    ? `enviada em ${recifeDay(submittedAt)} às ${recifeTime(submittedAt)} (Recife)`
    : 'sem data de envio';
  return `Demanda ${demandId}, ${sent}, ${failures} falhas, última execução: ${lastRunStatus ?? 'nenhuma'}`;
}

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
      const waiting = await listWaitingTooLong(prisma, new Date());
      console.log(
        [
          'Paradas (a fila desistiu):',
          flagged.length
            ? flagged
                .map(
                  ({ demandId, flaggedAt }) =>
                    `Demanda ${demandId}, parada desde ${recifeDay(flaggedAt!)} às ${recifeTime(flaggedAt!)} (Recife)`,
                )
                .join('\n')
            : 'Nenhuma demanda parada na triagem.',
          '',
          'Esperando demais (ainda na fila):',
          waiting.length
            ? waiting.map(formatWaiting).join('\n')
            : 'Nenhuma demanda esperando demais na triagem.',
        ].join('\n'),
      );
    } else if (await retryTriage(prisma, demandId)) {
      console.log(`Demanda ${demandId} de volta à fila.`);
    } else {
      throw new Error(
        `A demanda ${demandId} não está parada nem esperando demais na triagem.`,
      );
    }
  } finally {
    await prisma.onModuleDestroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
