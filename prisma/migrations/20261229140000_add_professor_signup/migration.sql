-- CreateEnum
CREATE TYPE "SituacaoCadastro" AS ENUM ('EM_ANALISE', 'APROVADO', 'RECUSADO');

-- AlterTable: quem já existe nasce aprovado; o padrão de novos cadastros passa a ser EM_ANALISE
ALTER TABLE "professors" ADD COLUMN "signupStatus" "SituacaoCadastro" NOT NULL DEFAULT 'APROVADO';
ALTER TABLE "professors" ALTER COLUMN "signupStatus" SET DEFAULT 'EM_ANALISE';

-- CreateTable
CREATE TABLE "professor_catalog_courses" (
    "professorId" INTEGER NOT NULL,
    "catalogCourseId" INTEGER NOT NULL,
    "status" "SituacaoCadastro" NOT NULL DEFAULT 'EM_ANALISE',

    CONSTRAINT "professor_catalog_courses_pkey" PRIMARY KEY ("professorId","catalogCourseId")
);

-- AddForeignKey
ALTER TABLE "professor_catalog_courses" ADD CONSTRAINT "professor_catalog_courses_professorId_fkey" FOREIGN KEY ("professorId") REFERENCES "professors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "professor_catalog_courses" ADD CONSTRAINT "professor_catalog_courses_catalogCourseId_fkey" FOREIGN KEY ("catalogCourseId") REFERENCES "catalog_courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
