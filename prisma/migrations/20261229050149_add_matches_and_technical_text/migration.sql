-- CreateEnum
CREATE TYPE "ForcaMatch" AS ENUM ('FORTE', 'BOA', 'FRACA');

-- AlterTable
ALTER TABLE "ai_runs" ADD COLUMN     "professorId" INTEGER;

-- AlterTable
ALTER TABLE "demand_invitations" ADD COLUMN     "automatic" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "demand_questions" ADD COLUMN     "technicalText" TEXT;

-- AlterTable
ALTER TABLE "demands" ADD COLUMN     "anonymousDescription" TEXT;

-- CreateTable
CREATE TABLE "demand_matches" (
    "demandId" INTEGER NOT NULL,
    "courseId" INTEGER NOT NULL,
    "strength" "ForcaMatch" NOT NULL,
    "reason" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demand_matches_pkey" PRIMARY KEY ("demandId","courseId")
);

-- CreateTable
CREATE TABLE "match_jobs" (
    "id" SERIAL NOT NULL,
    "demandId" INTEGER NOT NULL,
    "professorId" INTEGER NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "invalidOutputs" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "technical_text_jobs" (
    "id" SERIAL NOT NULL,
    "questionId" INTEGER NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "invalidOutputs" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "technical_text_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "demand_matches_courseId_idx" ON "demand_matches"("courseId");

-- CreateIndex
CREATE UNIQUE INDEX "match_jobs_demandId_professorId_key" ON "match_jobs"("demandId", "professorId");

-- CreateIndex
CREATE UNIQUE INDEX "technical_text_jobs_questionId_key" ON "technical_text_jobs"("questionId");

-- AddForeignKey
ALTER TABLE "demand_matches" ADD CONSTRAINT "demand_matches_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "demands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "demand_matches" ADD CONSTRAINT "demand_matches_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_jobs" ADD CONSTRAINT "match_jobs_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "demands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_jobs" ADD CONSTRAINT "match_jobs_professorId_fkey" FOREIGN KEY ("professorId") REFERENCES "professors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "technical_text_jobs" ADD CONSTRAINT "technical_text_jobs_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "demand_questions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
