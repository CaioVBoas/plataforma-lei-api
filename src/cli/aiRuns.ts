import 'dotenv/config';
import { PrismaService } from '../database/prisma.service';
import { AiRunsService } from '../modules/ai/aiRuns.service';

async function main() {
  const demandId = Number(process.argv[2]);
  if (!Number.isInteger(demandId) || demandId <= 0) {
    throw new Error('Uso: npm run ai:runs -- <id da demanda>');
  }

  const prisma = new PrismaService();
  try {
    const runs = await new AiRunsService(prisma).listByDemand(demandId);
    console.log(JSON.stringify(runs, null, 2));
  } finally {
    await prisma.onModuleDestroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
