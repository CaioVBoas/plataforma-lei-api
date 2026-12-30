-- AlterTable
ALTER TABLE "projects" ADD COLUMN     "deliveryComment" VARCHAR(1000),
ADD COLUMN     "deliveryConfirmedAt" TIMESTAMP(3);
