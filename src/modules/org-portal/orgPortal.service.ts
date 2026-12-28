import { Injectable, NotFoundException } from '@nestjs/common';
import { ParteProjeto, Prisma } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { PrismaService } from '../../database/prisma.service';
import { Notices, ProjectEvent } from '../notices/notices.service';
import {
  buildAcceptedProject,
  isLinked,
  LINKED_PROJECT,
} from '../projects/projects.rules';
import { toStageFields } from '../projects/projects.stages';
import { toAdoption, toStep } from '../projects/projects.steps';
import {
  demandHasSeat,
  endingData,
  lockOrganization,
  requireNextStage,
  requireOpenSemester,
} from '../projects/projects.workflow';

// `select` explícito: `ProjectMilestone.note` é anotação pedagógica interna do
// docente e nunca pode chegar à organização.
const orgProjectSelect = {
  id: true,
  stage: true,
  message: true,
  endedAt: true,
  endedBy: true,
  endReason: true,
  createdAt: true,
  title: true,
  agreedDeliverable: true,
  teams: true,
  startDate: true,
  endDate: true,
  outcomeSummary: true,
  outcomeAdoption: true,
  milestones: {
    select: { step: true, dueAt: true, doneAt: true },
    orderBy: { id: 'asc' },
  },
  course: {
    select: {
      name: true,
      code: true,
      semester: true,
      professor: {
        select: {
          name: true,
          department: true,
          phone: true,
          user: { select: { email: true } },
        },
      },
      coTeachers: {
        select: {
          professor: { select: { name: true } },
        },
      },
    },
  },
  demand: { select: { id: true, title: true } },
} satisfies Prisma.ProjectSelect;

type OrgProject = Prisma.ProjectGetPayload<{ select: typeof orgProjectSelect }>;

/** Sem vínculo aceito, do docente só vai o nome. */
function toOrgResponse(project: OrgProject) {
  const {
    milestones,
    outcomeAdoption,
    course,
    stage,
    message,
    endedAt,
    endedBy,
    endReason,
    ...rest
  } = project;
  const { professor, coTeachers, ...courseInfo } = course;
  const linked = isLinked(project);
  return {
    ...rest,
    ...toStageFields({ stage, message, endedAt, endedBy, endReason }),
    course: courseInfo,
    professor: {
      name: professor.name,
      department: linked ? professor.department : null,
      phone: linked ? professor.phone : null,
      email: linked ? professor.user.email : null,
    },
    coTeachers: linked
      ? (coTeachers ?? []).map((entry) => entry.professor.name)
      : [],
    milestones: milestones.map(({ step, ...milestone }) => ({
      ...milestone,
      step: toStep(step),
    })),
    outcomeAdoption: outcomeAdoption ? toAdoption(outcomeAdoption) : null,
  };
}

@Injectable()
export class OrgPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: Notices,
  ) {}

  async findAll(userId: string) {
    const partner = await this.getPartner(userId);
    const projects = await this.prisma.project.findMany({
      where: { ...LINKED_PROJECT, demand: { partnerId: partner.id } },
      select: orgProjectSelect,
      orderBy: { createdAt: 'desc' },
    });
    return projects.map(toOrgResponse);
  }

  async findOne(userId: string, id: number) {
    const partner = await this.getPartner(userId);
    const project = await this.getOwnProject(this.prisma, partner.id, id);
    if (!isLinked(project)) {
      throw new NotFoundException('Projeto não encontrado.');
    }
    return toOrgResponse(project);
  }

  async accept(userId: string, id: number) {
    const event = 'proposal_accepted';
    return this.changeProject(userId, id, event, async (tx, project) => {
      const stage = requireNextStage(
        project.stage,
        'accept',
        ParteProjeto.ORGANIZACAO,
      );
      if (!(await demandHasSeat(tx, project.demand.id))) {
        throw new BusinessRuleException(
          'O limite de turmas de vocês já foi atingido. Um lugar volta quando um projeto termina ou uma turma desiste.',
        );
      }
      const now = new Date();
      const calendar = await requireOpenSemester(
        tx,
        project.course.semester,
        now,
      );
      const { demand, course } = await tx.project.findUniqueOrThrow({
        where: { id },
        select: { demand: true, course: true },
      });
      return {
        stage,
        ...buildAcceptedProject(now, calendar, demand, course, project.teams),
      };
    });
  }

  async refuse(userId: string, id: number, reason?: string) {
    return this.end(userId, id, 'refuse', reason);
  }

  async withdraw(userId: string, id: number, reason?: string) {
    return this.end(userId, id, 'withdraw', reason);
  }

  private end(
    userId: string,
    id: number,
    action: 'refuse' | 'withdraw',
    reason?: string,
  ) {
    const event =
      action === 'refuse' ? 'proposal_refused' : 'withdrawn_by_organization';
    return this.changeProject(userId, id, event, (_tx, project) =>
      endingData(project.stage, action, ParteProjeto.ORGANIZACAO, reason),
    );
  }

  /** `change` recebe o projeto já travado e relido e devolve o que gravar. */
  private async changeProject(
    userId: string,
    id: number,
    event: ProjectEvent,
    change: (
      tx: Prisma.TransactionClient,
      project: OrgProject,
    ) => Prisma.ProjectUpdateInput | Promise<Prisma.ProjectUpdateInput>,
  ) {
    const partner = await this.getPartner(userId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const { demand } = await this.getOwnProject(tx, partner.id, id);
      await lockOrganization(tx, demand.id);
      const project = await this.getOwnProject(tx, partner.id, id);
      const announce = await this.notices.trackSeats(tx, { id: partner.id });
      const changed = await tx.project.update({
        where: { id },
        data: await change(tx, project),
        select: orgProjectSelect,
      });
      await this.notices.project(tx, id, event);
      await announce(`project-${id}`);
      return changed;
    });
    return toOrgResponse(updated);
  }

  private async getOwnProject(
    db: Prisma.TransactionClient,
    partnerId: number,
    id: number,
  ): Promise<OrgProject> {
    const project = await db.project.findFirst({
      where: { id, demand: { partnerId } },
      select: orgProjectSelect,
    });
    if (!project) {
      throw new NotFoundException('Projeto não encontrado.');
    }
    return project;
  }

  private async getPartner(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId: Number(userId) },
    });
    if (!partner) {
      throw new NotFoundException('Perfil de organização não encontrado.');
    }
    return partner;
  }
}
