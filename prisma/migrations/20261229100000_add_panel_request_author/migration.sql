-- AlterTable
ALTER TABLE "panel_requests" ADD COLUMN     "authorPartnerId" INTEGER;

-- AddForeignKey
ALTER TABLE "panel_requests" ADD CONSTRAINT "panel_requests_authorPartnerId_fkey" FOREIGN KEY ("authorPartnerId") REFERENCES "partners"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Só a organização escreve pedidos: os que já existem são dela.
UPDATE "panel_requests"
SET "authorPartnerId" = "demands"."partnerId"
FROM "projects"
JOIN "demands" ON "demands"."id" = "projects"."demandId"
WHERE "projects"."id" = "panel_requests"."projectId";
