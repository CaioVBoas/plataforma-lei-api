-- DropIndex
DROP INDEX "projects_demandId_key";

-- CreateIndex
CREATE INDEX "projects_demandId_idx" ON "projects"("demandId");
