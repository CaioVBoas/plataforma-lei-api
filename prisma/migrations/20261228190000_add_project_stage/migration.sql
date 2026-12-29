-- CreateEnum
CREATE TYPE "EstagioProjeto" AS ENUM ('ENVIADA', 'EM_NEGOCIACAO', 'REGISTRADA', 'RECUSADA', 'DESISTIDA');

-- CreateEnum
CREATE TYPE "ParteProjeto" AS ENUM ('DOCENTE', 'ORGANIZACAO');

-- AlterTable
-- Todo projeto que já existe foi levado pelo docente sem proposta: entra em negociação.
ALTER TABLE "projects" ADD COLUMN     "endReason" VARCHAR(500),
ADD COLUMN     "endedAt" TIMESTAMP(3),
ADD COLUMN     "endedBy" "ParteProjeto",
ADD COLUMN     "message" VARCHAR(600),
ADD COLUMN     "stage" "EstagioProjeto" NOT NULL DEFAULT 'EM_NEGOCIACAO';

-- Com a etapa do SIGAA concluída, já está registrado.
UPDATE "projects" SET "stage" = 'REGISTRADA'
WHERE EXISTS (
  SELECT 1 FROM "project_milestones"
  WHERE "project_milestones"."projectId" = "projects"."id"
    AND "project_milestones"."step" = 'SIGAA'
    AND "project_milestones"."doneAt" IS NOT NULL
);

-- Daqui em diante o registro nasce como proposta enviada.
ALTER TABLE "projects" ALTER COLUMN "stage" SET DEFAULT 'ENVIADA';
