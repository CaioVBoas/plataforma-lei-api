import { EtapaProjeto, EtapaSubmissao, Prisma } from '@prisma/client';

const REGISTERED = {
  some: { step: EtapaProjeto.SIGAA, doneAt: { not: null } },
} satisfies Prisma.ProjectMilestoneListRelationFilter;

/**
 * Trava as turmas e as etapas dos projetos delas, sempre nesta ordem e por id,
 * para dois pedidos não se travarem um ao outro. Quem apaga projeto precisa
 * disto: sem a trava, o SIGAA poderia ser registrado entre a consulta e o
 * DELETE.
 */
export async function lockCourses(
  tx: Prisma.TransactionClient,
  courseIds: number[],
): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "courses" WHERE "id" = ANY(${courseIds}::int[])
    ORDER BY "id" FOR UPDATE`;
  await tx.$queryRaw`
    SELECT m."id" FROM "project_milestones" m
    JOIN "projects" p ON p."id" = m."projectId"
    WHERE p."courseId" = ANY(${courseIds}::int[])
    ORDER BY m."id" FOR UPDATE OF m`;
}

/**
 * Apaga os projetos ainda sem registro no SIGAA e devolve as demandas ao
 * cardápio, menos as de organização que excluiu a conta: essas viram rascunho.
 * Chame depois de `lockCourses`.
 */
export async function releaseUnregisteredProjects(
  tx: Prisma.TransactionClient,
  where: Prisma.ProjectWhereInput,
): Promise<number> {
  const projects = await tx.project.findMany({
    where: { AND: [where, { NOT: { milestones: REGISTERED } }] },
    select: { id: true, demandId: true },
  });
  const demandIds = projects.map((project) => project.demandId);

  // A organização pode estar excluindo a conta agora: quem chegar depois
  // precisa enxergar o que o primeiro fez com a demanda.
  await tx.$queryRaw`
    SELECT "id" FROM "demands" WHERE "id" = ANY(${demandIds}::int[])
    ORDER BY "id" FOR UPDATE`;

  const { count } = await tx.project.deleteMany({
    where: { id: { in: projects.map((project) => project.id) } },
  });
  await tx.demand.updateMany({
    where: {
      id: { in: demandIds },
      partner: { accountDeletedAt: { not: null } },
    },
    data: { stage: EtapaSubmissao.RASCUNHO },
  });
  return count;
}
