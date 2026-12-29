import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../database/prisma.service';
import { AiQuota } from '../modules/ai/aiQuota';
import { AiService } from '../modules/ai/ai.service';
import { createAiRuntime } from '../modules/ai/aiRuntime';
import { CourseCatalogService } from '../modules/courseCatalog/courseCatalog.service';
import { InvitationThreshold } from '../modules/matchmaking/invitationThreshold';
import { MatchService } from '../modules/matchmaking/match.service';
import { MatchQueue } from '../modules/matchmaking/matchQueue.service';
import { Notices } from '../modules/notices/notices.service';

async function main() {
  const prisma = new PrismaService();
  try {
    const config = new ConfigService();
    const threshold = new InvitationThreshold(config);
    const ai = new AiService(prisma, createAiRuntime(config));
    const matchService = new MatchService(ai, new CourseCatalogService(prisma));
    const queued = await new MatchQueue(
      prisma,
      matchService,
      ai,
      new Notices(config, threshold),
      threshold,
      new AiQuota(),
    ).recalculateAll();
    if (queued === null) {
      throw new Error('IA não configurada (AI_PROVIDER): nada entrou na fila.');
    }
    console.log(
      `${queued} chamadas na fila do match. A API as processa uma a uma.`,
    );
  } finally {
    await prisma.onModuleDestroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
