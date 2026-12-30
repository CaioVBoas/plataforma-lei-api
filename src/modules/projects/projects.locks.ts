import { Prisma } from '@prisma/client';

/*
 * Ordem única das travas. Toda transação que precisa de mais de uma pega nesta
 * sequência, e nunca volta a uma anterior:
 *
 *   1. conta de quem pede        withActiveAccount
 *   2. turmas, por id            lockCourses ou holdCourse
 *   3. organizações, por id      lockOrganization ou lockOrganizations
 *   4. o resto                   demandas, projetos, etapas, perguntas, avisos
 *   5. fila do match             lockMatchRequests
 *   6. indicações automáticas    lockInvitations
 *
 * A linha da organização protege tudo o que é das demandas dela: estágio dos
 * projetos, lugares no limite e a volta ao cardápio. Por isso as linhas do
 * passo 4 não têm trava própria. A turma vem antes da organização porque quem
 * exclui a conta só sabe quais organizações travar depois que nenhuma proposta
 * nova pode entrar nas turmas dele.
 *
 * A fila do match vem antes das linhas de `match_jobs` e `demand_matches`:
 * quem as apaga pega a trava 89 primeiro, também quando a exclusão é em cascata
 * pela turma. Pegar ali também a 90 travaria com a gravação do match, que segura
 * o pedido e espera a 90. A gravação não pega a 89 porque trava antes as turmas
 * e a organização, como quem apaga.
 *
 * Depois de esperar uma trava, releia: o que foi lido antes pode já não valer.
 */

/** Para quem apaga, edita ou tira docente da turma. */
export async function lockCourses(
  tx: Prisma.TransactionClient,
  courseIds: number[],
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "courses" WHERE "id" = ANY(${courseIds}::int[])
    ORDER BY "id" FOR UPDATE`;
}

/** Para quem cria projeto na turma: só impede que ela suma ou perca docente. */
export async function holdCourse(
  tx: Prisma.TransactionClient,
  courseId: number,
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "courses" WHERE "id" = ${courseId} FOR KEY SHARE`;
}

/** Trava a organização dona da demanda. */
export async function lockOrganization(
  tx: Prisma.TransactionClient,
  demandId: number,
): Promise<void> {
  await tx.$queryRaw`
    SELECT p."id" FROM "partners" p JOIN "demands" d ON d."partnerId" = p."id"
    WHERE d."id" = ${demandId} FOR UPDATE OF p`;
}

export async function lockOrganizations(
  tx: Prisma.TransactionClient,
  partnerIds: number[],
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "partners" WHERE "id" = ANY(${partnerIds}::int[])
    ORDER BY "id" FOR UPDATE`;
}

const MATCH_REQUESTS_LOCK = 89;
const INVITATIONS_LOCK = 90;

/** Sem a trava, publicar e criar turma ao mesmo tempo perderia um par. */
export async function lockMatchRequests(
  tx: Prisma.TransactionClient,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MATCH_REQUESTS_LOCK})`;
}

/**
 * Para quem cria indicação automática ou apaga o que a alimenta: sem a trava,
 * duas transações passariam do limite de um docente. É uma só para todos, o que
 * evita travar docentes em ordens diferentes.
 */
export async function lockInvitations(
  tx: Prisma.TransactionClient,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${INVITATIONS_LOCK})`;
}
