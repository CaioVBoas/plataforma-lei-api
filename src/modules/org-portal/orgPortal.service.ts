import { Injectable, NotFoundException } from '@nestjs/common';
import { ParteProjeto, Prisma } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { withActiveAccount } from '../../common/utils/activeAccount';
import {
  isDeletedEmail,
  toVisibleEmail,
} from '../../common/utils/deletedAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { PrismaService } from '../../database/prisma.service';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { Notices, ProjectEvent } from '../notices/notices.service';
import { lockOrganization } from '../projects/projects.locks';
import {
  buildAcceptedProject,
  isClosed,
  isLinked,
  LINKED_PROJECT,
} from '../projects/projects.rules';
import { toStageFields } from '../projects/projects.stages';
import { toAdoption, toStep } from '../projects/projects.steps';
import {
  assertNotPaused,
  demandHasSeat,
  endingData,
  requireNextStage,
  requireOpenSemester,
} from '../projects/projects.workflow';

const teacherSelect = {
  name: true,
  department: true,
  phone: true,
  user: { select: { email: true } },
} satisfies Prisma.ProfessorSelect;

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
  deliveryConfirmedAt: true,
  deliveryComment: true,
  pausedAt: true,
  milestones: {
    select: { step: true, dueAt: true, doneAt: true },
    orderBy: { id: 'asc' },
  },
  course: {
    select: {
      name: true,
      code: true,
      semester: true,
      professor: { select: teacherSelect },
      coTeachers: {
        select: { professor: { select: teacherSelect } },
        orderBy: { professorId: 'asc' },
      },
    },
  },
  demand: { select: { id: true, title: true } },
} satisfies Prisma.ProjectSelect;

type OrgProject = Prisma.ProjectGetPayload<{ select: typeof orgProjectSelect }>;

/** Quem fala pela turma vem primeiro: se o responsável saiu, é um colega. */
function activeTeachers({ professor, coTeachers }: OrgProject['course']) {
  // Colega apagado no meio da leitura chega nulo, apesar do tipo.
  const colleagues = (coTeachers ?? []).flatMap(
    (entry) => entry.professor ?? [],
  );
  const hasLeft = isDeletedEmail(professor.user.email);
  return hasLeft && colleagues.length ? colleagues : [professor, ...colleagues];
}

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
    deliveryConfirmedAt,
    deliveryComment,
    pausedAt,
    ...rest
  } = project;
  const { name, code, semester } = course;
  const [teacher, ...colleagues] = activeTeachers(course);
  const linked = isLinked(project);
  return {
    ...rest,
    ...toStageFields({
      stage,
      message,
      endedAt,
      endedBy,
      endReason,
      deliveryConfirmedAt,
      deliveryComment,
      pausedAt,
    }),
    course: { name, code, semester },
    professor: {
      name: teacher.name,
      ...(linked && {
        department: teacher.department,
        phone: teacher.phone,
        email: toVisibleEmail(teacher.user?.email ?? ''),
      }),
    },
    coTeachers: linked ? colleagues.map((colleague) => colleague.name) : [],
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
    private readonly seats: SeatTracker,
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
    const accept = async (
      tx: Prisma.TransactionClient,
      project: OrgProject,
    ) => {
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
    };
    return this.changeProject(userId, id, accept, 'proposal_accepted');
  }

  async refuse(userId: string, id: number, reason?: string) {
    return this.end(userId, id, 'refuse', reason);
  }

  async withdraw(userId: string, id: number, reason?: string) {
    return this.end(userId, id, 'withdraw', reason);
  }

  /** Opcional e uma vez só. Não muda estágio, vaga nem cardápio. */
  async confirmDelivery(userId: string, id: number, comment?: string) {
    return this.changeProject(userId, id, (_tx, project) => {
      if (!isLinked(project)) {
        throw new NotFoundException('Projeto não encontrado.');
      }
      if (!isClosed(project)) {
        throw new BusinessRuleException(
          'A entrega só pode ser confirmada depois que o projeto encerra.',
        );
      }
      if (project.deliveryConfirmedAt) {
        throw new BusinessRuleException(
          'A entrega deste projeto já foi confirmada.',
        );
      }
      return {
        deliveryConfirmedAt: new Date(),
        deliveryComment: comment?.trim() || null,
      };
    });
  }

  private end(
    userId: string,
    id: number,
    action: 'refuse' | 'withdraw',
    reason?: string,
  ) {
    const event =
      action === 'refuse' ? 'proposal_refused' : 'withdrawn_by_organization';
    return this.changeProject(
      userId,
      id,
      (_tx, project) =>
        endingData(project.stage, action, ParteProjeto.ORGANIZACAO, reason),
      event,
    );
  }

  /** `change` recebe o projeto já travado e relido e devolve o que gravar. */
  private async changeProject(
    userId: string,
    id: number,
    change: (
      tx: Prisma.TransactionClient,
      project: OrgProject,
    ) => Prisma.ProjectUpdateInput | Promise<Prisma.ProjectUpdateInput>,
    event?: ProjectEvent,
  ) {
    const partner = await this.getPartner(userId);
    const updated = await withActiveAccount(
      this.prisma,
      parseUserId(userId),
      async (tx) => {
        const { demand } = await this.getOwnProject(tx, partner.id, id);
        await lockOrganization(tx, demand.id);
        const project = await this.getOwnProject(tx, partner.id, id);
        assertNotPaused(project);
        const announce = await this.seats.track(tx, { id: partner.id });
        const changed = await tx.project.update({
          where: { id },
          data: await change(tx, project),
          select: orgProjectSelect,
        });
        if (event) await this.notices.project(tx, id, event);
        await announce(`project-${id}`);
        return changed;
      },
    );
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
