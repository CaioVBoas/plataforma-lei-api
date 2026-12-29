import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { importCalendars, readCalendars } from './calendarImport';

async function main() {
  const calendars = readCalendars(process.argv[2]);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    await importCalendars(prisma, calendars);
  } finally {
    await prisma.$disconnect();
  }
  for (const { semester, isCurrent } of calendars) {
    console.log(
      `Semestre ${semester} gravado${isCurrent ? ' (vigente)' : ''}.`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
