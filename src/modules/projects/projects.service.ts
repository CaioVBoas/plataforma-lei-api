import { Injectable, NotFoundException } from '@nestjs/common';
import { EtapaProjeto, EtapaSubmissao, Prisma } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { PrismaService } from '../../database/prisma.service';
import { AdoptProjectDto } from './dto/adoptProject.dto';
import { CompleteMilestoneDto } from './dto/completeMilestone.dto';
import { UpdatePlanDto } from './dto/updatePlan.dto';
import { UpdateTeamsDto } from './dto/updateTeams.dto';
import {
  ProjectDetail,
  projectInclude,
  toProjectResponse,
} from './projects.mapper';
import { lockCourses, releaseUnregisteredProjects } from './projects.release';
import {
  buildInitialPlanSections,
  computeMilestoneDates,
  demandFitsCourseLevel,
  maxTeams,
  WORKLOAD_TEMPLATE,
} from './projects.rules';
import {
  MilestoneStep,
  STEP_ORDER,
  toAdocaoResultado,
  toEtapa,
} from './projects.steps';

const TAKEN_BY_SELECT = {
  course: {
    select: {
      professorId: true,
      coTeachers: { select: { professorId: true } },
    },
  },
} satisfies Prisma.ProjectSelect;

type TakenProject = Prisma.ProjectGetPayload<{
  select: typeof TAKEN_BY_SELECT;
}>;

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  async adopt(userId: string, dto: AdoptProjectDto) {
    const professor = await this.getProfessor(userId);

    const demand = await this.prisma.demand.findUnique({
      where: { id: dto.demandId },
      include: { project: { select: TAKEN_BY_SELECT } },
    });
    if (!demand || demand.stage !== EtapaSubmissao.PUBLICADA) {
      throw new NotFoundException('Demanda não encontrada.');
    }
    if (demand.project) {
      throw this.alreadyTaken(demand.project, professor.id);
    }

    const course = await this.prisma.course.findFirst({
      where: {
        id: dto.courseId,
        ...this.accessibleCourseWhere(professor.id),
      },
    });
    if (!course) {
      throw new NotFoundException('Disciplina não encontrada.');
    }

    const calendar = await this.prisma.academicCalendar.findUnique({
      where: { semester: course.semester },
    });
    if (!calendar) {
      throw new BusinessRuleException(
        'Não há calendário acadêmico para o semestre da disciplina.',
      );
    }

    const now = new Date();
    if (now > calendar.linkDeadline) {
      throw new BusinessRuleException(
        'O prazo semestral para vincular projetos já encerrou.',
      );
    }
    if (!demandFitsCourseLevel(demand.level, course.expectedLevel)) {
      throw new BusinessRuleException(
        'O nível da demanda excede o nível esperado da disciplina.',
      );
    }

    const adopted = await this.prisma.project.count({
      where: {
        courseId: course.id,
        milestones: {
          none: { step: EtapaProjeto.ENCERRAMENTO, doneAt: { not: null } },
        },
      },
    });
    if (adopted >= course.projectCapacity) {
      throw new BusinessRuleException(
        'A turma não tem vagas livres para novos projetos.',
      );
    }

    const teams = dto.teams ?? 1;
    this.assertTeamsFitCourse(teams, course);

    const dates = computeMilestoneDates(now, calendar);

    const data = {
      demandId: demand.id,
      courseId: course.id,
      title: demand.title,
      teams,
      startDate: calendar.startsAt,
      endDate: calendar.endsAt,
      milestones: {
        create: STEP_ORDER.map((step) => ({
          step: toEtapa(step),
          dueAt: dates[toEtapa(step)],
        })),
      },
      proposalSections: {
        create: buildInitialPlanSections(demand, course, teams),
      },
      workloads: { create: WORKLOAD_TEMPLATE },
    } satisfies Prisma.ProjectUncheckedCreateInput;
    let project: ProjectDetail;
    try {
      project = await withActiveAccount(
        this.prisma,
        professor.userId,
        async (tx) => {
          // Turma antes da demanda, na mesma ordem de quem apaga projetos.
          await tx.$queryRaw`
            SELECT "id" FROM "courses" WHERE "id" = ${course.id} FOR KEY SHARE`;
          // A organização pode ter excluído a conta depois da consulta acima.
          const [locked] = await tx.$queryRaw<{ stage: EtapaSubmissao }[]>`
            SELECT "stage" FROM "demands" WHERE "id" = ${demand.id} FOR UPDATE`;
          if (locked?.stage !== EtapaSubmissao.PUBLICADA) {
            throw new NotFoundException('Demanda não encontrada.');
          }
          await tx.demandWatcher.deleteMany({
            where: { demandId: demand.id, professorId: professor.id },
          });
          return tx.project.create({ data, include: projectInclude });
        },
      );
    } catch (error) {
      // Outro docente pode criar o projeto entre a consulta e a escrita.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const taken = await this.prisma.project.findUnique({
          where: { demandId: demand.id },
          select: TAKEN_BY_SELECT,
        });
        throw this.alreadyTaken(taken, professor.id);
      }
      throw error;
    }
    return toProjectResponse(project);
  }

  async findAll(userId: string) {
    const professor = await this.getProfessor(userId);
    const projects = await this.prisma.project.findMany({
      where: { course: this.accessibleCourseWhere(professor.id) },
      include: projectInclude,
      orderBy: { createdAt: 'desc' },
    });
    return projects.map(toProjectResponse);
  }

  async findOne(userId: string, id: number) {
    const professor = await this.getProfessor(userId);
    return toProjectResponse(await this.getOwnedProject(professor.id, id));
  }

  async updatePlan(userId: string, id: number, dto: UpdatePlanDto) {
    const professor = await this.getProfessor(userId);
    const project = await this.getOwnedProject(professor.id, id);

    if (this.isDone(project, EtapaProjeto.SIGAA)) {
      throw new BusinessRuleException(
        'O plano não pode mais ser editado após o registro no SIGAA.',
      );
    }

    const seen = new Set<number>();
    const edits = dto.sections.map((incoming) => {
      const section = project.proposalSections.find(
        (s) => s.order === incoming.order,
      );
      if (!section) {
        throw new NotFoundException(
          `Seção ${incoming.order} não existe neste plano.`,
        );
      }
      if (seen.has(incoming.order)) {
        throw new BusinessRuleException(
          `A seção ${incoming.order} foi enviada mais de uma vez.`,
        );
      }
      seen.add(incoming.order);
      if (incoming.text.length > section.limit) {
        throw new BusinessRuleException(
          `A seção "${section.title}" excede o limite de ${section.limit} caracteres.`,
        );
      }
      return { id: section.id, text: incoming.text };
    });

    // Por id, para dois pedidos não se travarem um ao outro.
    edits.sort((a, b) => a.id - b.id);
    await this.prisma.$transaction(
      edits.map(({ id: sectionId, text }) =>
        this.prisma.proposalSection.update({
          where: { id: sectionId },
          data: { text },
        }),
      ),
    );
    return this.findOne(userId, id);
  }

  async updateTeams(userId: string, id: number, dto: UpdateTeamsDto) {
    const professor = await this.getProfessor(userId);
    const project = await this.getOwnedProject(professor.id, id);
    this.assertTeamsFitCourse(dto.teams, project.course);

    const updated = await this.prisma.project.update({
      where: { id },
      data: { teams: dto.teams },
      include: projectInclude,
    });
    return toProjectResponse(updated);
  }

  async completeMilestone(
    userId: string,
    id: number,
    step: MilestoneStep,
    dto: CompleteMilestoneDto,
  ) {
    const professor = await this.getProfessor(userId);
    const project = await this.getOwnedProject(professor.id, id);
    const etapa = toEtapa(step);

    const milestone = project.milestones.find((m) => m.step === etapa);
    if (!milestone) {
      throw new NotFoundException('Etapa não encontrada neste projeto.');
    }
    if (milestone.doneAt) {
      throw new BusinessRuleException('Esta etapa já foi concluída.');
    }

    const pending = STEP_ORDER.slice(0, STEP_ORDER.indexOf(step)).find(
      (previous) => !this.isDone(project, toEtapa(previous)),
    );
    if (pending) {
      throw new BusinessRuleException(
        `Conclua a etapa "${pending}" antes de "${step}".`,
      );
    }

    if (step === MilestoneStep.SIGAA && !dto.sigaaCode) {
      throw new BusinessRuleException(
        'Informe o código do SIGAA para concluir esta etapa.',
      );
    }
    if (step === MilestoneStep.CLOSING && !dto.outcome) {
      throw new BusinessRuleException(
        'Informe o resumo e o nível de adoção para encerrar o projeto.',
      );
    }

    const projectData: Prisma.ProjectUpdateInput = {};
    if (step === MilestoneStep.SIGAA) {
      projectData.sigaaCode = dto.sigaaCode;
    }
    if (step === MilestoneStep.CLOSING && dto.outcome) {
      projectData.outcomeSummary = dto.outcome.summary;
      projectData.outcomeAdoption = toAdocaoResultado(dto.outcome.adoption);
    }

    const updated = await withActiveAccount(
      this.prisma,
      professor.userId,
      async (tx) => {
        const { count } = await tx.projectMilestone.updateMany({
          where: { id: milestone.id, doneAt: null },
          data: {
            doneAt: new Date(),
            ...(dto.note !== undefined && { note: dto.note }),
          },
        });
        if (count === 0) {
          if (await tx.project.count({ where: { id } })) {
            throw new BusinessRuleException('Esta etapa já foi concluída.');
          }
          throw new NotFoundException('Projeto não encontrado.');
        }
        return tx.project.update({
          where: { id },
          data: projectData,
          include: projectInclude,
        });
      },
    );
    return toProjectResponse(updated);
  }

  async withdraw(userId: string, id: number): Promise<void> {
    const professor = await this.getProfessor(userId);
    const project = await this.getOwnedProject(professor.id, id);

    await this.prisma.$transaction(async (tx) => {
      await lockCourses(tx, [project.courseId]);
      if ((await releaseUnregisteredProjects(tx, { id: project.id })) > 0) {
        return;
      }
      if (await tx.project.count({ where: { id: project.id } })) {
        throw new BusinessRuleException(
          'Não é possível desistir após o registro no SIGAA.',
        );
      }
      // Um clique duplo já apagou o projeto.
      throw new NotFoundException('Projeto não encontrado.');
    });
  }

  /** Sem projeto na releitura, quem venceu a corrida já desistiu dele. */
  private alreadyTaken(
    project: TakenProject | null,
    professorId: number,
  ): BusinessRuleException {
    const isMine =
      project !== null &&
      (project.course.professorId === professorId ||
        project.course.coTeachers.some((ct) => ct.professorId === professorId));
    return new BusinessRuleException(
      isMine
        ? 'Você já levou esta demanda para uma disciplina.'
        : 'Outro docente já levou esta demanda para uma disciplina.',
    );
  }

  private async getProfessor(userId: string) {
    const professor = await this.prisma.professor.findUnique({
      where: { userId: Number(userId) },
    });
    if (!professor) {
      throw new NotFoundException('Perfil de docente não encontrado.');
    }
    return professor;
  }

  private accessibleCourseWhere(professorId: number): Prisma.CourseWhereInput {
    return {
      OR: [{ professorId }, { coTeachers: { some: { professorId } } }],
    };
  }

  /** Projeto de outra pessoa é tratado como inexistente. */
  private async getOwnedProject(
    professorId: number,
    id: number,
  ): Promise<ProjectDetail> {
    const project = await this.prisma.project.findFirst({
      where: { id, course: this.accessibleCourseWhere(professorId) },
      include: projectInclude,
    });
    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
    }
    return project;
  }

  private isDone(project: ProjectDetail, etapa: EtapaProjeto): boolean {
    return project.milestones.some((m) => m.step === etapa && m.doneAt);
  }

  private assertTeamsFitCourse(
    teams: number,
    course: { enrolledStudents: number; teamSize: number },
  ) {
    const limit = maxTeams(course.enrolledStudents, course.teamSize);
    if (teams > limit) {
      throw new BusinessRuleException(
        `A turma comporta no máximo ${limit} equipe(s).`,
      );
    }
  }
}
