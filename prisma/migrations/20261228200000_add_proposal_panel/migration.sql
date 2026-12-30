-- CreateEnum
CREATE TYPE "CampoPainel" AS ENUM ('ESCOPO', 'ENTREGAVEIS', 'KICKOFF', 'PARCIAL', 'FINAL');

-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "panelVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "scope" VARCHAR(2000);

-- CreateTable
CREATE TABLE "panel_requests" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "panel_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "panel_changes" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "side" "ParteProjeto" NOT NULL,
    "field" "CampoPainel" NOT NULL,
    "before" TEXT NOT NULL,
    "after" TEXT NOT NULL,

    CONSTRAINT "panel_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "panel_requests_projectId_idx" ON "panel_requests"("projectId");

-- CreateIndex
CREATE INDEX "panel_changes_projectId_idx" ON "panel_changes"("projectId");

-- AddForeignKey
ALTER TABLE "panel_requests" ADD CONSTRAINT "panel_requests_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "panel_changes" ADD CONSTRAINT "panel_changes_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Quem já foi aceito começa com o escopo da demanda, como nos aceites novos.
-- O entregável combinado e as datas das etapas são os que já estão gravados.
UPDATE "projects"
SET "scope" = LEFT(COALESCE(NULLIF("demands"."scopeNote", ''), "demands"."expectedOutcome", ''), 2000)
FROM "demands"
WHERE "demands"."id" = "projects"."demandId"
  AND "projects"."stage" IN ('EM_NEGOCIACAO', 'REGISTRADA');
