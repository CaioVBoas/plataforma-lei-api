import { EtapaProjeto, EtapaSubmissao, Prisma } from '@prisma/client';
import { AVAILABLE_DEMAND } from './projects.rules';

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
 * Demanda de organização que excluiu a conta não volta ao cardápio: sem
 * projeto em aberto, vira rascunho. Chame depois de encerrar ou apagar o
 * projeto dela.
 */
export async function hideDemandsOfDeletedPartners(
  tx: Prisma.TransactionClient,
  demandIds: number[],
): Promise<void> {
  // A organização pode estar excluindo a conta agora: quem chegar depois
  // precisa enxergar o que o primeiro fez com a demanda.
  await tx.$queryRaw`
    SELECT "id" FROM "demands" WHERE "id" = ANY(${demandIds}::int[])
    ORDER BY "id" FOR UPDATE`;
  await tx.demand.updateMany({
    where: {
      id: { in: demandIds },
      partner: { accountDeletedAt: { not: null } },
      ...AVAILABLE_DEMAND,
    },
    data: { stage: EtapaSubmissao.RASCUNHO },
  });
}

/**
 * Apaga os projetos ainda sem registro no SIGAA e devolve as demandas ao
 * cardápio, menos as de organização que excluiu a conta. Chame depois de
 * `lockCourses`.
 */
export async function releaseUnregisteredProjects(
  tx: Prisma.TransactionClient,
  where: Prisma.ProjectWhereInput,
): Promise<number> {
  const projects = await tx.project.findMany({
    where: { AND: [where, { NOT: { milestones: REGISTERED } }] },
    select: { id: true, demandId: true },
  });
  const { count } = await tx.project.deleteMany({
    where: { id: { in: projects.map((project) => project.id) } },
  });
  await hideDemandsOfDeletedPartners(
    tx,
    projects.map((project) => project.demandId),
  );
  return count;
}
