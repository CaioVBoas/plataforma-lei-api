
-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "endReasonAuthorId" INTEGER,
ADD COLUMN     "messageAuthorId" INTEGER;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_messageAuthorId_fkey" FOREIGN KEY ("messageAuthorId") REFERENCES "professors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_endReasonAuthorId_fkey" FOREIGN KEY ("endReasonAuthorId") REFERENCES "professors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

