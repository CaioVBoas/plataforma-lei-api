-- CreateEnum
CREATE TYPE "TipoExecucaoIa" AS ENUM ('TRIAGEM', 'MATCH', 'INDICACAO', 'TRADUCAO');

-- CreateEnum
CREATE TYPE "StatusExecucaoIa" AS ENUM ('OK', 'ERRO_PROVEDOR', 'SAIDA_INVALIDA');

-- CreateTable
CREATE TABLE "ai_runs" (
    "id" SERIAL NOT NULL,
    "demandId" INTEGER,
    "kind" "TipoExecucaoIa" NOT NULL,
    "status" "StatusExecucaoIa" NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "output" JSONB,
    "rawOutput" TEXT,
    "error" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "costUsd" DECIMAL(12,8),
    "latencyMs" INTEGER NOT NULL,
    "attempt" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_runs_demandId_createdAt_idx" ON "ai_runs"("demandId", "createdAt");

-- AddForeignKey
ALTER TABLE "ai_runs" ADD CONSTRAINT "ai_runs_demandId_fkey" FOREIGN KEY ("demandId") REFERENCES "demands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

