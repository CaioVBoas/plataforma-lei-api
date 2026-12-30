import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  CatalogEntry,
  importCourseCatalog,
} from '../src/modules/courseCatalog/courseCatalog.import';
import { SKILL_VOCABULARY } from '../src/modules/skills/skillVocabulary';

// Caminho a partir da raiz: o JSON não é compilado para dist/, a imagem o leva em prisma/
const CATALOG_PATH = 'prisma/data/courseCatalog.json';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  await prisma.skill.createMany({
    data: SKILL_VOCABULARY.map((name) => ({ name })),
    skipDuplicates: true,
  });
  console.log(`Vocabulário de competências: ${SKILL_VOCABULARY.length}.`);

  const catalog = JSON.parse(
    readFileSync(CATALOG_PATH, 'utf-8'),
  ) as CatalogEntry[];
  const total = await importCourseCatalog(prisma, catalog);
  console.log(`Catálogo de cadeiras importado: ${total}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
