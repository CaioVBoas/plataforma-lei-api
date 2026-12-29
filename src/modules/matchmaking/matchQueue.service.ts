import { Injectable } from '@nestjs/common';
import { EtapaSubmissao, MatchJob, Prisma } from '@prisma/client';
import { hideNames, ORGANIZATION_MARK } from '../../common/utils/hideNames';
import { PrismaService } from '../../database/prisma.service';
import { AiJobQueue, JobFailure, JobProgress } from '../ai/aiJobQueue';
import { AiQuota } from '../ai/aiQuota';
import { AiService } from '../ai/ai.service';
import { lockOrganization } from '../projects/projects.locks';
import { demandHasSeat } from '../projects/projects.workflow';
import { inviteStrongMatches } from './automaticInvitations';
import { MatchService } from './match.service';
import { MATCH_PROMPT_VERSION } from './match.prompt';
import { CourseMatch, MatchCourse, MatchDemand } from './match.types';
import {
  CURRENT_COURSE,
  currentCoursesOf,
  matchableDemand,
  MOST_RECENT_FIRST,
} from './matchScope';
import { STORED_STRENGTH } from './matchStrength';

/** Chave da trava que põe em ordem os pedidos de match. */
const REQUEST_LOCK = 89;

const DEMAND_TO_MATCH = {
  skills: { include: { skill: true } },
  partner: { select: { name: true, focalName: true } },
} satisfies Prisma.DemandInclude;

type DemandToMatch = Prisma.DemandGetPayload<{
  include: typeof DEMAND_TO_MATCH;
}>;

interface Pair {
  demandId: number;
  professorId: number;
}

/** Calcula em segundo plano o que está em `match_jobs`: demanda por docente. */
@Injectable()
export class MatchQueue extends AiJobQueue<MatchJob> {
  constructor(
    prisma: PrismaService,
    private readonly matchService: MatchService,
    private readonly ai: AiService,
    quota: AiQuota,
  ) {
    super(prisma, Prisma.raw('match_jobs'), quota);
  }

  /** Na transação que publica a demanda. */
  async demandPublished(
    tx: Prisma.TransactionClient,
    demandId: number,
  ): Promise<void> {
    await tx.demandMatch.deleteMany({ where: { demandId } });
    if (!this.ai.isAvailable) return;
    await lockRequests(tx);
    const professorIds = await teachersThisSemester(tx);
    await requestMatchJobs(
      tx,
      professorIds.map((professorId) => ({ demandId, professorId })),
    );
  }

  /** Na transação que cria a turma ou muda o que o match lê dela. */
  async courseChanged(
    tx: Prisma.TransactionClient,
    courseId: number,
  ): Promise<void> {
    await tx.demandMatch.deleteMany({ where: { courseId } });
    if (!this.ai.isAvailable) return;
    await lockRequests(tx);
    const course = await tx.course.findFirst({
      where: { id: courseId, ...CURRENT_COURSE },
      select: {
        professorId: true,
        coTeachers: { select: { professorId: true } },
      },
    });
    if (!course) return;
    const professorIds = [course, ...course.coTeachers].map(
      ({ professorId }) => professorId,
    );
    await requestMenu(tx, professorIds);
  }

  /**
   * Põe na fila o cardápio inteiro para quem tem turma no semestre. Serve para o
   * que já existia antes de ligar a IA ou antes de um prompt novo. Devolve
   * quantas chamadas entraram, ou `null` sem IA configurada.
   */
  async recalculateAll(): Promise<number | null> {
    if (!this.ai.isAvailable) return null;
    return this.prisma.$transaction(async (tx) => {
      await lockRequests(tx);
      return requestMenu(tx, await teachersThisSemester(tx));
    });
  }

  protected isPaused(): boolean {
    return !this.ai.isAvailable;
  }

  protected subject(job: MatchJob): string {
    return `Match da demanda ${job.demandId} com o docente ${job.professorId}`;
  }

  protected save(id: number, progress: JobProgress): Promise<unknown> {
    return this.prisma.matchJob.updateMany({ where: { id }, data: progress });
  }

  protected async giveUp(job: MatchJob): Promise<void> {
    await this.prisma.matchJob.deleteMany({ where: { id: job.id } });
    this.logger.error(
      `${this.subject(job)}: desisti depois de respostas sem uso. Vale a contagem de competências.`,
    );
  }

  protected settle(): Promise<void> {
    return Promise.resolve();
  }

  protected async handle(job: MatchJob): Promise<JobFailure | undefined> {
    const demand = await this.prisma.demand.findFirst({
      where: { id: job.demandId, stage: EtapaSubmissao.PUBLICADA },
      include: DEMAND_TO_MATCH,
    });
    const courses = await currentCourses(this.prisma, job.professorId);
    if (
      !demand ||
      !courses.length ||
      !(await demandHasSeat(this.prisma, demand.id))
    ) {
      await this.prisma.matchJob.deleteMany({ where: { id: job.id } });
      return;
    }

    const { matches, failure } = await this.matchService.match(
      toMatchDemand(demand),
      courses,
    );
    if (failure) return failure;
    await this.write(job, courses, matches);
  }

  /**
   * Grava só o que ainda vale: o pedido não foi trocado, a demanda segue
   * publicada e a turma está como foi enviada.
   */
  private async write(
    job: MatchJob,
    sent: MatchCourse[],
    matches: CourseMatch[],
  ): Promise<void> {
    const { demandId, professorId } = job;
    await this.prisma.$transaction(async (tx) => {
      // A ordem de `projects.locks`: as turmas, depois a organização. O docente
      // vem travado para duas filas não passarem do limite de indicações.
      await tx.$queryRaw`SELECT id FROM courses WHERE id IN (${Prisma.join(sent.map(({ id }) => id))}) ORDER BY id FOR NO KEY UPDATE`;
      await lockOrganization(tx, demandId);
      await tx.$queryRaw`SELECT id FROM professors WHERE id = ${professorId} FOR NO KEY UPDATE`;
      const published = await tx.demand.count({
        where: { id: demandId, stage: EtapaSubmissao.PUBLICADA },
      });
      const { count } = await tx.matchJob.deleteMany({
        where: { id: job.id },
      });
      if (!count || !published || !(await demandHasSeat(tx, demandId))) {
        this.logger.log(`${this.subject(job)}: resultado velho descartado.`);
        return;
      }

      const now = await currentCourses(tx, professorId);
      const unchanged = new Set(now.map((course) => JSON.stringify(course)));
      for (const course of sent) {
        if (!unchanged.has(JSON.stringify(course))) continue;
        await tx.demandMatch.deleteMany({
          where: { demandId, courseId: course.id },
        });
        const match = matches.find(({ courseId }) => courseId === course.id);
        if (!match) continue;
        await tx.demandMatch.create({
          data: {
            demandId,
            courseId: course.id,
            strength: STORED_STRENGTH[match.strength],
            reason: match.reason,
            promptVersion: MATCH_PROMPT_VERSION,
          },
        });
      }
      await inviteStrongMatches(tx, professorId);
    });
  }
}

/** Sem a trava, publicar e criar turma ao mesmo tempo perderia o par. */
async function lockRequests(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REQUEST_LOCK})`;
}

async function teachersThisSemester(
  tx: Prisma.TransactionClient,
): Promise<number[]> {
  const professors = await tx.professor.findMany({
    where: {
      OR: [
        { courses: { some: CURRENT_COURSE } },
        { coTaughtCourses: { some: { course: CURRENT_COURSE } } },
      ],
    },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  return professors.map(({ id }) => id);
}

/** Na ordem da fila: as indicações saem das demandas mais recentes. */
async function requestMenu(
  tx: Prisma.TransactionClient,
  professorIds: number[],
): Promise<number> {
  const demands = await tx.demand.findMany({
    where: await matchableDemand(tx),
    orderBy: MOST_RECENT_FIRST,
    select: { id: true },
  });
  const pairs = demands.flatMap(({ id }) =>
    professorIds.map((professorId) => ({ demandId: id, professorId })),
  );
  await requestMatchJobs(tx, pairs);
  return pairs.length;
}

/**
 * Um pedido que já existe troca de id e recomeça a contagem de falhas. Duas
 * listas e uma data, não um parâmetro por par: o Postgres aceita 65535 deles.
 * Os ids saem na ordem da lista.
 */
export async function requestMatchJobs(
  tx: Prisma.TransactionClient,
  pairs: Pair[],
): Promise<void> {
  if (!pairs.length) return;
  const demandIds = pairs.map(({ demandId }) => demandId);
  const professorIds = pairs.map(({ professorId }) => professorId);
  await tx.$executeRaw`
    INSERT INTO match_jobs ("demandId", "professorId", "nextAttemptAt")
    SELECT pair."demandId", pair."professorId", ${new Date()}
    FROM unnest(${demandIds}::int[], ${professorIds}::int[])
      WITH ORDINALITY AS pair("demandId", "professorId", position)
    ORDER BY pair.position
    ON CONFLICT ("demandId", "professorId") DO UPDATE
    SET id = excluded.id, failures = 0, "invalidOutputs" = 0,
        "nextAttemptAt" = excluded."nextAttemptAt"`;
}

async function currentCourses(
  prisma: Prisma.TransactionClient,
  professorId: number,
): Promise<MatchCourse[]> {
  const courses = await prisma.course.findMany({
    where: currentCoursesOf(professorId),
    include: { skills: { include: { skill: true } } },
    orderBy: { id: 'asc' },
  });
  return courses.map((course) => ({
    id: course.id,
    name: course.name,
    description: course.syllabus,
    skills: course.skills.map(({ skill }) => skill.name).sort(),
    level: course.expectedLevel,
  }));
}

/**
 * O que vai à IA. `description` da demanda fica de fora: guarda o texto como a
 * organização escreveu, com as pessoas. O nome dela e o do ponto focal saem.
 */
function toMatchDemand(demand: DemandToMatch): MatchDemand {
  const hide = (text: string) =>
    hideNames(text, [
      { name: demand.partner.name, mark: ORGANIZATION_MARK },
      { name: demand.partner.focalName ?? '', mark: ORGANIZATION_MARK },
    ]);
  return {
    id: demand.id,
    title: hide(demand.title),
    problem: hide(demand.problem),
    description: hide(demand.anonymousDescription ?? ''),
    skills: demand.skills.map(({ skill }) => skill.name),
    level: demand.level,
  };
}
