import { Injectable, NotFoundException } from '@nestjs/common';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  ParteProjeto,
  Prisma,
} from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { PrismaService } from '../../database/prisma.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { Notices } from '../notices/notices.service';
import { CompleteMilestoneDto } from './dto/completeMilestone.dto';
import { CreateProposalDto } from './dto/createProposal.dto';
import { UpdatePlanDto } from './dto/updatePlan.dto';
import { UpdateTeamsDto } from './dto/updateTeams.dto';
import {
  ProjectDetail,
  projectView,
  toProjectResponse,
} from './projects.mapper';
import { holdCourse, lockOrganization } from './projects.locks';
import {
  countsTowardLimit,
  demandFitsCourseLevel,
  isLinked,
  isRegistered,
  maxTeams,
} from './projects.rules';
import {
  MilestoneStep,
  STEP_ORDER,
  toAdocaoResultado,
  toEtapa,
} from './projects.steps';
import {
  assertNotPaused,
  demandHasSeat,
  endingData,
  hideDemandsOfDeletedPartners,
  requireNextStage,
  requireOpenSemester,
  stageRefusal,
} from './projects.workflow';

@Injectable()
export class ProjectsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: Notices,
    private readonly seats: SeatTracker,
    private readonly matchQueue: MatchQueue,
  ) {}

  async propose(userId: string, dto: CreateProposalDto) {
    const professor = await this.getProfessor(userId);

    const project = await withActiveAccount(
      this.prisma,
      professor.userId,
      (tx) => this.createProposal(tx, professor.id, dto),
    );
    return toProjectResponse(project);
  }

  private async createProposal(
    tx: Prisma.TransactionClient,
    professorId: number,
    dto: CreateProposalDto,
  ): Promise<ProjectDetail> {
    await holdCourse(tx, dto.courseId);
    // Num clique duplo, o segundo pedido espera e já encontra a proposta.
    await lockOrganization(tx, dto.demandId);

    const demand = await tx.demand.findUnique({
      where: { id: dto.demandId },
      include: { partner: { select: { accountDeletedAt: true } } },
    });
    if (!demand || demand.stage !== EtapaSubmissao.PUBLICADA) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    const course = await tx.course.findFirst({
      where: {
        id: dto.courseId,
        ...this.accessibleCourseWhere(professorId),
      },
    });
    if (!course) {
      throw new NotFoundException('Turma não encontrada.');
    }

    await this.assertCourseCanPropose(tx, demand.id, course.id);
    if (demand.partner.accountDeletedAt) {
      throw new BusinessRuleException(
        'A organização saiu da plataforma e não recebe mais turmas.',
      );
    }
    if (!(await demandHasSeat(tx, demand.id))) {
      throw new BusinessRuleException(
        'A organização já está com todas as turmas que pode receber. Esta demanda volta ao cardápio quando abrir um lugar.',
      );
    }

    await requireOpenSemester(tx, course.semester, new Date());
    if (!demandFitsCourseLevel(demand.level, course.expectedLevel)) {
      throw new BusinessRuleException(
        'O nível da demanda excede o nível esperado da turma.',
      );
    }

    const teams = dto.teams ?? 1;
    this.assertTeamsFitCourse(teams, course);

    const project = await tx.project.create({
      data: {
        demandId: demand.id,
        courseId: course.id,
        title: demand.title,
        message: dto.message?.trim() || null,
        messageAuthorId: professorId,
        teams,
      },
      ...projectView,
    });
    await tx.demandWatcher.deleteMany({
      where: { demandId: demand.id, professorId },
    });
    await this.notices.project(tx, project.id, 'proposal_received');
    // A demanda levada deixa de ocupar a vaga de indicação da turma
    await this.matchQueue.refillCourse(tx, course.id);
    return project;
  }

  private async assertCourseCanPropose(
    tx: Prisma.TransactionClient,
    demandId: number,
    courseId: number,
  ) {
    const previous = await tx.project.findMany({
      where: { demandId, courseId },
      select: {
        stage: true,
        pausedAt: true,
        milestones: { select: { step: true, doneAt: true } },
      },
    });
    if (previous.some(({ stage }) => stage === EstagioProjeto.RECUSADA)) {
      throw new BusinessRuleException(
        'A organização já recusou esta turma nesta demanda.',
      );
    }
    if (previous.some(({ stage }) => stage === EstagioProjeto.ENVIADA)) {
      throw new BusinessRuleException(
        'Esta turma já tem uma proposta esperando resposta nesta demanda.',
      );
    }
    if (previous.some((project) => countsTowardLimit(project))) {
      throw new BusinessRuleException('Esta turma já está nesta demanda.');
    }
  }

  async findAll(userId: string) {
    const professor = await this.getProfessor(userId);
    const projects = await this.prisma.project.findMany({
      where: { course: this.accessibleCourseWhere(professor.id) },
      ...projectView,
      orderBy: { createdAt: 'desc' },
    });
    return projects.map(toProjectResponse);
  }

  async findOne(userId: string, id: number) {
    const professor = await this.getProfessor(userId);
    return toProjectResponse(
      await this.getOwnedProject(this.prisma, professor.id, id),
    );
  }

  async updatePlan(userId: string, id: number, dto: UpdatePlanDto) {
    return this.changeProject(userId, id, async (tx, project) => {
      if (isRegistered(project)) {
        throw new BusinessRuleException(
          'O plano não pode mais ser editado após o registro no SIGAA.',
        );
      }
      this.assertLinked(project);

      const seen = new Set<number>();
      for (const incoming of dto.sections) {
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
        await tx.proposalSection.update({
          where: { id: section.id },
          data: { text: incoming.text },
        });
      }
      return tx.project.findUniqueOrThrow({
        where: { id },
        ...projectView,
      });
    });
  }

  async updateTeams(userId: string, id: number, dto: UpdateTeamsDto) {
    return this.changeProject(userId, id, async (tx, project) => {
      if (project.stage !== EstagioProjeto.ENVIADA) {
        this.assertLinked(project);
      }
      this.assertTeamsFitCourse(dto.teams, project.course);

      return tx.project.update({
        where: { id },
        data: { teams: dto.teams },
        ...projectView,
      });
    });
  }

  async completeMilestone(
    userId: string,
    id: number,
    step: MilestoneStep,
    dto: CompleteMilestoneDto,
  ) {
    return this.changeProject(userId, id, async (tx, project) => {
      this.assertLinked(project);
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
        projectData.stage = requireNextStage(
          project.stage,
          'register',
          ParteProjeto.DOCENTE,
        );
        projectData.sigaaCode = dto.sigaaCode;
      }
      if (step === MilestoneStep.CLOSING && dto.outcome) {
        projectData.outcomeSummary = dto.outcome.summary;
        projectData.outcomeAdoption = toAdocaoResultado(dto.outcome.adoption);
      }

      // Encerrar libera o lugar da turma no limite da organização.
      const announce =
        step === MilestoneStep.CLOSING
          ? await this.seats.track(tx, {
              demands: { some: { projects: { some: { id } } } },
            })
          : undefined;

      await tx.projectMilestone.update({
        where: { id: milestone.id },
        data: {
          doneAt: new Date(),
          ...(dto.note !== undefined && { note: dto.note }),
        },
      });
      const updated = await tx.project.update({
        where: { id },
        data: projectData,
        ...projectView,
      });
      await announce?.(`project-${id}`);
      return updated;
    });
  }

  async withdraw(userId: string, id: number, reason?: string): Promise<void> {
    await this.changeProject(userId, id, async (tx, project, professorId) => {
      const announce = await this.seats.track(tx, {
        demands: { some: { projects: { some: { id } } } },
      });
      const updated = await tx.project.update({
        where: { id },
        data: {
          ...endingData(
            project.stage,
            'withdraw',
            ParteProjeto.DOCENTE,
            reason,
          ),
          endReasonAuthor: { connect: { id: professorId } },
        },
        ...projectView,
      });
      await this.notices.project(tx, id, 'withdrawn_by_teacher');
      await announce(`project-${id}`);
      return updated;
    });
  }

  /** Entrega o projeto a `change` já travado e relido. */
  private async changeProject(
    userId: string,
    id: number,
    change: (
      tx: Prisma.TransactionClient,
      project: ProjectDetail,
      professorId: number,
    ) => Promise<ProjectDetail>,
  ) {
    const professor = await this.getProfessor(userId);
    const changed = await withActiveAccount(
      this.prisma,
      professor.userId,
      async (tx) => {
        const { demandId } = await this.getOwnedProject(tx, professor.id, id);
        await lockOrganization(tx, demandId);
        const project = await this.getOwnedProject(tx, professor.id, id);
        assertNotPaused(project);
        const result = await change(tx, project, professor.id);
        await hideDemandsOfDeletedPartners(tx, { id: demandId });
        return result;
      },
    );
    return toProjectResponse(changed);
  }

  private assertLinked(project: ProjectDetail) {
    if (!isLinked(project)) throw stageRefusal(project.stage);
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
    db: Prisma.TransactionClient,
    professorId: number,
    id: number,
  ): Promise<ProjectDetail> {
    const project = await db.project.findFirst({
      where: { id, course: this.accessibleCourseWhere(professorId) },
      ...projectView,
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
