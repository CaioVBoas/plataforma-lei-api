-- AlterTable
ALTER TABLE "demands" ADD COLUMN     "limitations" TEXT[],
ADD COLUMN     "risks" TEXT[],
ADD COLUMN     "triageRunId" INTEGER;

-- AlterTable
ALTER TABLE "triage_answers" ADD COLUMN     "askedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ALTER COLUMN "answer" DROP NOT NULL,
ALTER COLUMN "answeredAt" DROP NOT NULL,
ALTER COLUMN "answeredAt" DROP DEFAULT;

-- CreateTable
CREATE TABLE "triage_jobs" (
    "id" SERIAL NOT NULL,
    "demandId" INTEGER NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "invalidOutputs" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "flaggedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "triage_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "demand_catalog_courses" (
    "demandId" INTEGER NOT NULL,
    "catalogCourseId" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,

    CONSTRAINT "demand_catalog_courses_pkey" PRIMARY KEY ("demandId","catalogCourseId")
);

-- CreateIndex
CREATE UNIQUE INDEX "triage_jobs_demandId_key" ON "triage_jobs"("demandId");

-- AddForeignKey
ALTER TABLE "demands" ADD CONSTRAINT "demands_triageRunId_fkey" FOREIGN KEY ("triageRunId") REFERENCES "ai_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "triage_jobs" ADD CONSTRAINT "triage_jobs_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "demands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demand_catalog_courses" ADD CONSTRAINT "demand_catalog_courses_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "demands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demand_catalog_courses" ADD CONSTRAINT "demand_catalog_courses_catalogCourseId_fkey" FOREIGN KEY ("catalogCourseId") REFERENCES "catalog_courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- O que já existia: perguntas respondidas foram feitas até a data da resposta,
-- pergunta em aberto vira linha e o que está em triagem entra na fila
UPDATE "triage_answers" SET "askedAt" = "answeredAt";

INSERT INTO "triage_answers" ("demandId", "question", "askedAt")
SELECT "id", "reviewNote", COALESCE("reviewedAt", "updatedAt")
FROM "demands"
WHERE "stage" = 'AJUSTE_PEDIDO' AND "reviewNote" <> '' AND "reviewKind" IS DISTINCT FROM 'BARRADA';

INSERT INTO "triage_jobs" ("demandId") SELECT "id" FROM "demands" WHERE "stage" = 'EM_TRIAGEM';
