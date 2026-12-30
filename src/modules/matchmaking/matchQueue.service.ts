import { Injectable } from '@nestjs/common';
import { EtapaSubmissao, MatchJob, Prisma } from '@prisma/client';
import { hasTeacherLeft } from '../../common/utils/activeAccount';
import { hideNames, ORGANIZATION_MARK } from '../../common/utils/hideNames';
import { PrismaService } from '../../database/prisma.service';
import { AiJobQueue, JobFailure, JobProgress } from '../ai/aiJobQueue';
import { AiQuota } from '../ai/aiQuota';
import { AiService } from '../ai/ai.service';
import { eraseRunTexts } from '../ai/runErasure';
import { Notices } from '../notices/notices.service';
import {
  lockInvitations,
  lockMatchRequests,
  lockOrganization,
} from '../projects/projects.locks';
import { demandHasSeat } from '../projects/projects.workflow';
import { inviteMatches } from './automaticInvitations';
import { InvitationThreshold } from './invitationThreshold';
import { MatchService } from './match.service';
import { MATCH_PROMPT_VERSION } from './match.prompt';
import { CourseMatch, MatchCourse, MatchDemand } from './match.types';
import {
  ACTIVE_TEACHER,
  CURRENT_COURSE,
  currentCoursesOf,
  matchableDemand,
  MOST_RECENT_FIRST,
} from './matchScope';
import { STORED_STRENGTH } from './matchStrength';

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
    private readonly notices: Notices,
    private readonly threshold: InvitationThreshold,
    quota: AiQuota,
  ) {
    super(prisma, Prisma.raw('match_jobs'), quota);
  }

  /** Na transação que publica a demanda. */
  async demandPublished(
    tx: Prisma.TransactionClient,
    demandId: number,
  ): Promise<void> {
    await lockMatchRequests(tx);
    await tx.demandMatch.deleteMany({ where: { demandId } });
    await this.requestDemands(tx, [demandId]);
  }

  /**
   * Na transação que muda quem está no cardápio. A demanda que voltou é
   * comparada de novo: turma criada ou editada enquanto ela estava fora ficou
   * sem match.
   */
  async menuChanged(
    tx: Prisma.TransactionClient,
    opened: number[],
    closed: number[],
  ): Promise<void> {
    if (!opened.length && !closed.length) return;
    await this.requestDemands(tx, opened);
    const openedMatch = {
      demandId: { in: opened },
      course: CURRENT_COURSE,
    } satisfies Prisma.DemandMatchWhereInput;
    const affected = await tx.professor.findMany({
      where: {
        OR: [
          {
            invitations: {
              some: { automatic: true, demandId: { in: closed } },
            },
          },
          { courses: { some: { matches: { some: openedMatch } } } },
          {
            coTaughtCourses: {
              some: { course: { matches: { some: openedMatch } } },
            },
          },
        ],
      },
      select: { id: true },
    });
    await this.refill(
      tx,
      affected.map(({ id }) => id),
    );
  }

  /** Na transação que abre ou fecha vaga de indicação destes docentes. */
  async refill(
    tx: Prisma.TransactionClient,
    professorIds: number[],
  ): Promise<void> {
    await inviteMatches(
      tx,
      professorIds,
      this.threshold.strengths,
      this.notices,
    );
  }

  /** Na transação que cria a proposta da turma ou apaga a turma. */
  async refillCourse(
    tx: Prisma.TransactionClient,
    courseId: number,
  ): Promise<void> {
    await this.refill(tx, await teachersOf(tx, courseId));
  }

  /** Na transação que cria a turma ou muda o que o match lê dela. */
  async courseChanged(
    tx: Prisma.TransactionClient,
    courseId: number,
  ): Promise<void> {
    await lockMatchRequests(tx);
    await tx.demandMatch.deleteMany({ where: { courseId } });
    const professorIds = await teachersOf(tx, courseId);
    await this.requestMenuFor(tx, courseId, professorIds);
    // Sem IA ou fora do semestre não entra pedido, e a vaga fica livre agora
    await this.refill(tx, professorIds);
  }

  /** Na transação que põe o co-docente na turma. */
  async teacherJoined(
    tx: Prisma.TransactionClient,
    courseId: number,
    professorId: number,
  ): Promise<void> {
    await this.requestMenuFor(tx, courseId, [professorId]);
    await this.refill(tx, [professorId]);
  }

  /** Na transação que tira destes docentes uma turma, depois de tirar. */
  async teachersLeft(
    tx: Prisma.TransactionClient,
    professorIds: number[],
  ): Promise<void> {
    await lockMatchRequests(tx);
    // Sem turma no semestre não há o que comparar, e o pedido guardaria a vaga
    await tx.matchJob.deleteMany({
      where: {
        professorId: { in: professorIds },
        professor: {
          courses: { none: CURRENT_COURSE },
          coTaughtCourses: { none: { course: CURRENT_COURSE } },
        },
      },
    });
    await this.refill(tx, professorIds);
  }

  /**
   * Na exclusão da conta do docente, depois de ele sair das turmas dos outros.
   * O match é da turma: a que continua com um colega mantém o dele.
   */
  async eraseTeacher(
    tx: Prisma.TransactionClient,
    professorId: number,
    abandonedCourse: Prisma.CourseWhereInput,
  ): Promise<void> {
    await lockMatchRequests(tx);
    await lockInvitations(tx);
    await tx.matchJob.deleteMany({ where: { professorId } });
    // A pergunta respondida fica para a organização; a versão técnica era dele
    const asked = { teacherId: professorId };
    await tx.technicalTextJob.deleteMany({ where: { question: asked } });
    await tx.demandQuestion.updateMany({
      where: asked,
      data: { technicalText: null },
    });
    await tx.demandMatch.deleteMany({ where: { course: abandonedCourse } });
    await eraseRunTexts(tx, { professorId }, ['MATCH']);
    // A pergunta dele vai junto com a resposta para a versão técnica
    await eraseRunTexts(
      tx,
      { demand: { questions: { some: { teacherId: professorId } } } },
      ['TRADUCAO'],
    );
  }

  /**
   * Na exclusão da conta da organização, depois de encerradas as propostas. A
   * versão técnica segue a regra das perguntas da triagem: com turma aceita, o
   * docente já leu e ela fica.
   */
  async erasePartner(
    tx: Prisma.TransactionClient,
    partnerId: number,
  ): Promise<void> {
    await lockMatchRequests(tx);
    await lockInvitations(tx);
    const demand = { partnerId };
    const automatic = { demand, automatic: true };
    const invited = await tx.demandInvitation.findMany({
      where: automatic,
      distinct: ['professorId'],
      select: { professorId: true },
    });
    await tx.technicalTextJob.deleteMany({ where: { question: { demand } } });
    await tx.matchJob.deleteMany({ where: { demand } });
    await tx.demandMatch.deleteMany({ where: { demand } });
    // A frase da indicação é a do match, escrita sobre a demanda
    await tx.demandInvitation.deleteMany({ where: automatic });
    await tx.demand.updateMany({
      where: demand,
      data: { anonymousDescription: null },
    });
    await eraseRunTexts(tx, { demand }, ['MATCH', 'TRADUCAO']);
    await this.refill(
      tx,
      invited.map(({ professorId }) => professorId),
    );
  }

  /**
   * Põe na fila o cardápio inteiro para quem tem turma no semestre. Serve para o
   * que já existia antes de ligar a IA ou antes de um prompt novo. Devolve
   * quantas chamadas entraram, ou `null` sem IA configurada.
   */
  async recalculateAll(): Promise<number | null> {
    if (!this.ai.isAvailable) return null;
    return this.prisma.$transaction(async (tx) => {
      await lockMatchRequests(tx);
      return requestMenu(tx, await teachersThisSemester(tx));
    });
  }

  private async requestDemands(
    tx: Prisma.TransactionClient,
    demandIds: number[],
  ): Promise<void> {
    if (!demandIds.length || !this.ai.isAvailable) return;
    await lockMatchRequests(tx);
    const demands = await tx.demand.findMany({
      where: {
        id: { in: demandIds },
        stage: EtapaSubmissao.PUBLICADA,
        skills: { some: {} },
      },
      orderBy: MOST_RECENT_FIRST,
      select: { id: true },
    });
    const pairs: Pair[] = [];
    for (const { id } of demands) {
      // Match guardado desta versão do prompt continua valendo: editar a turma
      // o apaga. Só entra quem tem turma sem ele.
      const professorIds = await teachersThisSemester(tx, {
        matches: {
          none: { demandId: id, promptVersion: MATCH_PROMPT_VERSION },
        },
      });
      pairs.push(
        ...professorIds.map((professorId) => ({ demandId: id, professorId })),
      );
    }
    await requestMatchJobs(tx, pairs);
  }

  /** O cardápio inteiro, se a turma é do semestre atual. */
  private async requestMenuFor(
    tx: Prisma.TransactionClient,
    courseId: number,
    professorIds: number[],
  ): Promise<void> {
    if (!this.ai.isAvailable) return;
    await lockMatchRequests(tx);
    const current = await tx.course.count({
      where: { id: courseId, ...CURRENT_COURSE },
    });
    if (current) await requestMenu(tx, professorIds);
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
    await this.prisma.$transaction(async (tx) => {
      await lockMatchRequests(tx);
      await tx.matchJob.deleteMany({ where: { id: job.id } });
      // O pedido segurava uma vaga de indicação
      await this.refill(tx, [job.professorId]);
    });
    this.logger.error(
      `${this.subject(job)}: desisti depois de respostas sem uso. Vale a contagem de competências.`,
    );
  }

  /**
   * A conta de um dos lados pode ser excluída durante a chamada, depois de
   * apagados os textos: o que a chamada gravou sai aqui.
   */
  protected async settle(job: MatchJob): Promise<void> {
    const { demandId, professorId } = job;
    await this.prisma.$transaction(async (tx) => {
      const teacherLeft = await hasTeacherLeft(tx, professorId);
      await lockOrganization(tx, demandId);
      const partnerLeft = await tx.demand.count({
        where: { id: demandId, partner: { accountDeletedAt: { not: null } } },
      });
      if (teacherLeft) await eraseRunTexts(tx, { professorId }, ['MATCH']);
      if (partnerLeft) await eraseRunTexts(tx, { demandId }, ['MATCH']);
    });
  }

  protected async handle(job: MatchJob): Promise<JobFailure | undefined> {
    const demand = await this.prisma.demand.findUnique({
      where: { id: job.demandId },
      include: DEMAND_TO_MATCH,
    });
    const courses = await currentCourses(this.prisma, job.professorId);
    if (!demand || !courses.length || !(await this.isStillWanted(job))) {
      await this.prisma.matchJob.deleteMany({ where: { id: job.id } });
      return;
    }

    const { matches, failure } = await this.matchService.match(
      toMatchDemand(demand),
      courses,
      {
        professorId: job.professorId,
        isStillWanted: () => this.isStillWanted(job),
      },
    );
    if (failure?.reason === 'CANCELADA') {
      await this.prisma.matchJob.deleteMany({ where: { id: job.id } });
      this.logger.log(`${this.subject(job)}: o pedido perdeu o sentido.`);
      return;
    }
    if (failure) return failure;
    await this.write(job, courses, matches);
  }

  /** O pedido segue na fila, a demanda no cardápio e o docente na plataforma. */
  private async isStillWanted(job: MatchJob): Promise<boolean> {
    const pending = await this.prisma.matchJob.count({
      where: {
        id: job.id,
        demand: { stage: EtapaSubmissao.PUBLICADA },
        professor: ACTIVE_TEACHER,
      },
    });
    return pending > 0 && demandHasSeat(this.prisma, job.demandId);
  }

  /**
   * Grava só o que ainda vale: o pedido não foi trocado, a demanda segue no
   * cardápio e a turma está como foi enviada.
   */
  private async write(
    job: MatchJob,
    sent: MatchCourse[],
    matches: CourseMatch[],
  ): Promise<void> {
    const { demandId, professorId } = job;
    await this.prisma.$transaction(async (tx) => {
      // A ordem de `projects.locks`: as turmas, depois a organização
      await tx.$queryRaw`SELECT id FROM courses WHERE id IN (${Prisma.join(sent.map(({ id }) => id))}) ORDER BY id FOR NO KEY UPDATE`;
      await lockOrganization(tx, demandId);
      const { count } = await tx.matchJob.deleteMany({
        where: { id: job.id },
      });
      const published = await tx.demand.count({
        where: { id: demandId, stage: EtapaSubmissao.PUBLICADA },
      });
      if (!count || !published || !(await demandHasSeat(tx, demandId))) {
        this.logger.log(`${this.subject(job)}: resultado velho descartado.`);
        return;
      }

      const now = await currentCourses(tx, professorId);
      const unchanged = new Set(now.map((course) => JSON.stringify(course)));
      const teachers = new Set([professorId]);
      for (const course of sent) {
        if (!unchanged.has(JSON.stringify(course))) continue;
        for (const id of await teachersOf(tx, course.id)) teachers.add(id);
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
      // O match é da turma: vale para todos os docentes dela
      await this.refill(tx, [...teachers]);
    });
  }
}

/** `lacking` restringe a quem tem alguma turma do semestre nessa condição. */
async function teachersThisSemester(
  tx: Prisma.TransactionClient,
  lacking: Prisma.CourseWhereInput = {},
): Promise<number[]> {
  const course = { ...CURRENT_COURSE, ...lacking };
  const professors = await tx.professor.findMany({
    where: {
      ...ACTIVE_TEACHER,
      OR: [
        { courses: { some: course } },
        { coTaughtCourses: { some: { course } } },
      ],
    },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  return professors.map(({ id }) => id);
}

/** Docentes da turma que ainda estão na plataforma. */
async function teachersOf(
  tx: Prisma.TransactionClient,
  courseId: number,
): Promise<number[]> {
  const professors = await tx.professor.findMany({
    where: {
      ...ACTIVE_TEACHER,
      OR: [
        { courses: { some: { id: courseId } } },
        { coTaughtCourses: { some: { courseId } } },
      ],
    },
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
    include: {
      skills: { include: { skill: true } },
      catalogCourse: { select: { key: true } },
    },
    orderBy: { id: 'asc' },
  });
  return courses.map((course) => ({
    id: course.id,
    name: course.name,
    courseKey: course.catalogCourse?.key ?? null,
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
