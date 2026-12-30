-- DropForeignKey
ALTER TABLE "demands" DROP CONSTRAINT "demands_reservedByProfessorId_fkey";

-- AlterTable
ALTER TABLE "demands" DROP COLUMN "reservationDeadline",
DROP COLUMN "reservedByProfessorId";
