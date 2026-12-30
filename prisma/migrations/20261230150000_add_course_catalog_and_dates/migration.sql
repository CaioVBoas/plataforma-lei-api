-- AlterTable
ALTER TABLE "academic_calendars" ALTER COLUMN "endsAt" DROP NOT NULL,
ALTER COLUMN "linkDeadline" DROP NOT NULL,
ALTER COLUMN "midtermAt" DROP NOT NULL,
ALTER COLUMN "finalAt" DROP NOT NULL;

-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "catalogCourseId" INTEGER,
ADD COLUMN     "endsAt" TIMESTAMP(3),
ADD COLUMN     "finalAt" TIMESTAMP(3),
ADD COLUMN     "linkDeadline" TIMESTAMP(3),
ADD COLUMN     "midtermAt" TIMESTAMP(3),
ALTER COLUMN "code" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "courses_professorId_catalogCourseId_semester_key" ON "courses"("professorId", "catalogCourseId", "semester");

-- AddForeignKey
ALTER TABLE "courses" ADD CONSTRAINT "courses_catalogCourseId_fkey" FOREIGN KEY ("catalogCourseId") REFERENCES "catalog_courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

