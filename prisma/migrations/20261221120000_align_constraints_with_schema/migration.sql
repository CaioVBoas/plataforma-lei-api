-- Alinha o banco ao schema.prisma: as migrations anteriores deixaram diferenças.

-- Apagar o usuário de um estudante apaga também o estudante.
ALTER TABLE "students" DROP CONSTRAINT "students_userId_fkey",
ADD CONSTRAINT "students_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Um semestre com disciplinas não pode ser apagado ("semester" é obrigatório, então SET NULL nunca funcionaria).
ALTER TABLE "courses" DROP CONSTRAINT "courses_semester_fkey",
ADD CONSTRAINT "courses_semester_fkey" FOREIGN KEY ("semester") REFERENCES "academic_calendars"("semester") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Padrões que só serviam para preencher linhas existentes; a API sempre envia esses campos.
ALTER TABLE "demands" ALTER COLUMN "title" DROP DEFAULT,
ALTER COLUMN "constraints" DROP DEFAULT,
ALTER COLUMN "offers" DROP DEFAULT;
