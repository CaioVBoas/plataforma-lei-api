-- CreateTable
CREATE TABLE "catalog_courses" (
    "id" SERIAL NOT NULL,
    "key" TEXT NOT NULL,
    "code" TEXT,
    "name" TEXT NOT NULL,
    "workloadHours" INTEGER NOT NULL,
    "syllabus" TEXT,
    "syllabusVariants" JSONB,
    "content" TEXT,
    "contentVariants" JSONB,
    "programs" JSONB NOT NULL,
    "sourceProgram" TEXT NOT NULL,
    "sourcePage" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "catalog_courses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "catalog_courses_key_key" ON "catalog_courses"("key");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_courses_code_key" ON "catalog_courses"("code");
