-- CreateEnum
CREATE TYPE "TipoRevisao" AS ENUM ('PERGUNTA', 'BARRADA');

-- AlterTable
ALTER TABLE "demands" ADD COLUMN     "reviewKind" "TipoRevisao";

-- CreateTable
CREATE TABLE "triage_answers" (
    "id" SERIAL NOT NULL,
    "demandId" INTEGER NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "answeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "triage_answers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "triage_answers_demandId_idx" ON "triage_answers"("demandId");

-- AddForeignKey
ALTER TABLE "triage_answers" ADD CONSTRAINT "triage_answers_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "demands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
