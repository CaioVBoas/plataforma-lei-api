import {
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ParteProjeto, Prisma } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { toDay } from '../../common/utils/recifeDay';
import { PrismaService } from '../../database/prisma.service';
import { requireCourseDates } from '../calendar/courseDates';
import { isLinked, isRegistered } from '../projects/projects.rules';
import { lockOrganization } from '../projects/projects.locks';
import { PanelDto } from './dto/panel.dto';
import { UpdatePanelDto } from './dto/updatePanel.dto';
import {
  FIELD_TO_DB,
  milestoneOf,
  PanelProject,
  panelSelect,
  panelValues,
  toPanelResponse,
} from './panel.mapper';
import {
  calendarProblem,
  changedFields,
  FieldChange,
  isPanelDate,
  PanelDate,
  STEP_OF_DATE,
} from './panel.rules';

@Injectable()
export class PanelService {
  constructor(private readonly prisma: PrismaService) {}

  async findOne(
    side: ParteProjeto,
    userId: string,
    id: number,
  ): Promise<PanelDto> {
    return toPanelResponse(
      await this.getPanel(this.prisma, side, parseUserId(userId), id),
    );
  }

  async update(
    side: ParteProjeto,
    userId: string,
    id: number,
    dto: UpdatePanelDto,
  ): Promise<PanelDto> {
    return this.changePanel(side, userId, id, async (tx, project) => {
      if (dto.version !== project.panelVersion) {
        throw new ConflictException({
          statusCode: HttpStatus.CONFLICT,
          error: 'Conflict',
          code: 'PANEL_OUTDATED',
          message:
            'O painel mudou desde que você abriu. Confira a versão nova antes de salvar.',
        });
      }

      const { scope, deliverables, calendar } = dto;
      const changes = changedFields(panelValues(project), {
        scope,
        deliverables,
        ...calendar,
      });
      if (changes.length === 0) return;

      this.assertDatesCanChange(project, changes);
      await this.save(tx, id, project, side, changes);
    });
  }

  async createRequest(
    userId: string,
    id: number,
    text: string,
  ): Promise<PanelDto> {
    return this.changePanel(
      ParteProjeto.ORGANIZACAO,
      userId,
      id,
      async (tx) => {
        await tx.panelRequest.create({
          data: { projectId: id, text: text.trim() },
        });
      },
    );
  }

  /** Resolver de novo não muda nada: fica a data da primeira vez. */
  async resolveRequest(
    userId: string,
    id: number,
    requestId: number,
  ): Promise<PanelDto> {
    return this.changePanel(
      ParteProjeto.DOCENTE,
      userId,
      id,
      async (tx, project) => {
        if (!project.panelRequests.some((r) => r.id === requestId)) {
          throw new NotFoundException('Pedido de ajuste não encontrado.');
        }
        await tx.panelRequest.updateMany({
          where: { id: requestId, resolvedAt: null },
          data: { resolvedAt: new Date() },
        });
      },
    );
  }

  /**
   * Usa a trava da proposta: o registro no SIGAA e a desistência esperam a
   * edição terminar, e vice-versa. `change` recebe o projeto relido depois dela.
   */
  private async changePanel(
    side: ParteProjeto,
    userId: string,
    id: number,
    change: (
      tx: Prisma.TransactionClient,
      project: PanelProject,
    ) => Promise<void>,
  ): Promise<PanelDto> {
    const user = parseUserId(userId);
    const changed = await withActiveAccount(this.prisma, user, async (tx) => {
      const { demandId } = await this.getPanel(tx, side, user, id);
      await lockOrganization(tx, demandId);
      const project = await this.getPanel(tx, side, user, id);
      if (isRegistered(project)) {
        throw new BusinessRuleException(
          'O projeto já está registrado no SIGAA. O painel ficou só para leitura.',
        );
      }
      await change(tx, project);
      return this.getPanel(tx, side, user, id);
    });
    return toPanelResponse(changed);
  }

  private assertDatesCanChange(project: PanelProject, changes: FieldChange[]) {
    const changed = changes
      .map(({ field }) => field)
      .filter((field): field is PanelDate => isPanelDate(field));
    if (changed.length === 0) return;

    if (
      changed.some((date) => milestoneOf(project, STEP_OF_DATE[date]).doneAt)
    ) {
      throw new BusinessRuleException(
        'A data de uma etapa já concluída não muda.',
      );
    }

    const dates = panelValues(project);
    for (const { field, after } of changes) dates[field] = after;
    const { calendar } = project.course;
    if (!calendar) {
      throw new BusinessRuleException(
        'Não há calendário acadêmico para o semestre da turma.',
      );
    }
    const { endsAt } = requireCourseDates(project.course, calendar);
    const problem = calendarProblem(
      dates,
      { start: toDay(calendar.startsAt), end: toDay(endsAt) },
      changed,
    );
    if (problem) throw new BusinessRuleException(problem);
  }

  private async save(
    tx: Prisma.TransactionClient,
    id: number,
    project: PanelProject,
    side: ParteProjeto,
    changes: FieldChange[],
  ) {
    const data: Prisma.ProjectUpdateInput = { panelVersion: { increment: 1 } };
    for (const { field, after } of changes) {
      if (isPanelDate(field)) {
        await tx.projectMilestone.update({
          where: { id: milestoneOf(project, STEP_OF_DATE[field]).id },
          data: { dueAt: new Date(after) },
        });
      } else if (field === 'scope') {
        data.scope = after;
      } else {
        data.agreedDeliverable = after;
      }
    }
    await tx.project.update({ where: { id }, data });

    const at = new Date();
    await tx.panelChange.createMany({
      data: changes.map(({ field, before, after }) => ({
        projectId: id,
        at,
        side,
        field: FIELD_TO_DB[field],
        before,
        after,
      })),
    });
  }

  /** Projeto alheio e proposta sem aceite são tratados como inexistentes. */
  private async getPanel(
    db: Prisma.TransactionClient,
    side: ParteProjeto,
    userId: number,
    id: number,
  ): Promise<PanelProject> {
    const project = await db.project.findFirst({
      where: { id, ...this.accessWhere(side, userId) },
      select: panelSelect,
    });
    if (!project || !isLinked(project)) {
      throw new NotFoundException('Projeto não encontrado.');
    }
    return project;
  }

  private accessWhere(
    side: ParteProjeto,
    userId: number,
  ): Prisma.ProjectWhereInput {
    if (side === ParteProjeto.ORGANIZACAO) {
      return { demand: { partner: { userId } } };
    }
    return {
      course: {
        OR: [
          { professor: { userId } },
          { coTeachers: { some: { professor: { userId } } } },
        ],
      },
    };
  }
}
