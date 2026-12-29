import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  Prisma,
} from '@prisma/client';
import { DELETED_EMAIL_DOMAIN } from '../../common/utils/deletedAccount';
import { recifeDay, toDay } from '../../common/utils/recifeDay';
import { PrismaService } from '../../database/prisma.service';
import {
  isAwaitingMatch,
  visibleAutomaticInvitations,
} from '../matchmaking/automaticInvitations';
import { isMailEnabled } from '../notifications/mailEnabled';
import { NoticeKind, NoticePayload } from '../notifications/templates/notice';
import { COUNTING_PROJECT, isRegistered } from '../projects/projects.rules';
import { demandHasSeat } from '../projects/projects.workflow';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Até quantos dias depois do vencimento ainda se avisa: aviso velho não sai. */
const OVERDUE_WINDOW_DAYS = 2;

/** Por quanto tempo um aviso enviado ou desistido fica guardado. */
const RETENTION_DAYS = 30;

const STEP_NAMES: Record<EtapaProjeto, string> = {
  [EtapaProjeto.PLANO]: 'Revisar o plano',
  [EtapaProjeto.KICKOFF]: 'Reunião de abertura',
  [EtapaProjeto.SIGAA]: 'Registro no SIGAA',
  [EtapaProjeto.PARCIAL]: 'Entrega parcial',
  [EtapaProjeto.FINAL]: 'Entrega final',
  [EtapaProjeto.ENCERRAMENTO]: 'Encerramento',
};

const teacherPath = {
  demand: (id: number) => `/cardapio/${id}`,
  project: (id: number) => `/projetos/${id}`,
};
const organizationPath = (demandId: number) =>
  `/organizacao/demandas/${demandId}`;
const QUESTIONS_TAB = '?aba=perguntas';

const TEACHERS_OF_COURSE = {
  select: {
    professor: { select: { userId: true } },
    coTeachers: { select: { professor: { select: { userId: true } } } },
  },
} satisfies Prisma.CourseDefaultArgs;

type CourseTeachers = Prisma.CourseGetPayload<typeof TEACHERS_OF_COURSE>;

const teachersOf = ({ professor, coTeachers }: CourseTeachers) => [
  professor.userId,
  ...coTeachers.map((coTeacher) => coTeacher.professor.userId),
];

const SUBMITTED_DEMAND = {
  select: {
    id: true,
    title: true,
    submittedAt: true,
    partner: { select: { userId: true } },
  },
} satisfies Prisma.DemandDefaultArgs;

type SubmittedDemand = Prisma.DemandGetPayload<typeof SUBMITTED_DEMAND>;

/** Cada envio tem a própria publicação ou devolução. */
const submissionKey = ({ id, submittedAt }: SubmittedDemand) =>
  `demand-${id}-${submittedAt?.toISOString()}`;

export type ProjectEvent = Extract<
  NoticeKind,
  | 'proposal_received'
  | 'proposal_accepted'
  | 'proposal_refused'
  | 'withdrawn_by_organization'
  | 'withdrawn_by_teacher'
  | 'organization_left'
  | 'organization_left_project'
  | 'project_paused'
>;

const FOR_ORGANIZATION: ProjectEvent[] = [
  'proposal_received',
  'withdrawn_by_teacher',
  'project_paused',
];

interface Notice {
  kind: NoticeKind;
  /** Nulo quando a conta não existe mais: o aviso não entra na fila. */
  userId: number | null;
  /** O que torna o acontecimento único: o mesmo não gera dois e-mails. */
  key: string;
  payload: NoticePayload;
}

/**
 * Coloca avisos na fila, na transação do acontecimento que os gerou. Quem envia
 * é o `NoticeDispatcher`. Com o e-mail desligado, nada entra.
 */
@Injectable()
export class Notices {
  readonly enabled: boolean;

  constructor(config: ConfigService) {
    this.enabled = isMailEnabled(config);
  }

  async project(
    tx: Prisma.TransactionClient,
    projectId: number,
    event: ProjectEvent,
  ): Promise<void> {
    if (!this.enabled) return;
    const project = await tx.project.findUniqueOrThrow({
      where: { id: projectId },
      select: {
        stage: true,
        endReason: true,
        demand: {
          select: {
            id: true,
            title: true,
            partner: { select: { userId: true } },
          },
        },
        course: TEACHERS_OF_COURSE,
      },
    });
    const { demand, course, endReason } = project;
    const forOrganization = FOR_ORGANIZATION.includes(event);
    const recipients = forOrganization
      ? [demand.partner.userId]
      : teachersOf(course);
    const payload = {
      title: demand.title,
      projectId,
      path: forOrganization
        ? organizationPath(demand.id)
        : teacherPath.project(projectId),
      ...(endReason && { reason: endReason }),
      ...(event === 'organization_left_project' && {
        registered: isRegistered(project),
      }),
    };
    await this.add(
      tx,
      recipients.map((userId) => ({
        kind: event,
        userId,
        key: `project-${projectId}`,
        payload,
      })),
    );
  }

  async questionAsked(
    tx: Prisma.TransactionClient,
    questionId: number,
  ): Promise<void> {
    if (!this.enabled) return;
    const { demand } = await tx.demandQuestion.findUniqueOrThrow({
      where: { id: questionId },
      select: {
        demand: {
          select: {
            id: true,
            title: true,
            partner: { select: { userId: true } },
          },
        },
      },
    });
    await this.add(tx, [
      {
        kind: 'question_asked',
        userId: demand.partner.userId,
        key: `question-${questionId}`,
        payload: {
          title: demand.title,
          path: `${organizationPath(demand.id)}${QUESTIONS_TAB}`,
        },
      },
    ]);
  }

  async questionAnswered(
    tx: Prisma.TransactionClient,
    questionId: number,
  ): Promise<void> {
    if (!this.enabled) return;
    const { demand, teacher, answeredAt } =
      await tx.demandQuestion.findUniqueOrThrow({
        where: { id: questionId },
        select: {
          answeredAt: true,
          teacher: { select: { userId: true } },
          demand: { select: { id: true, title: true } },
        },
      });
    await this.add(tx, [
      {
        kind: 'question_answered',
        userId: teacher.userId,
        // Cada resposta gravada é um acontecimento, mesmo com texto repetido.
        key: `question-${questionId}-${answeredAt?.toISOString()}`,
        payload: {
          title: demand.title,
          path: `${teacherPath.demand(demand.id)}${QUESTIONS_TAB}`,
        },
      },
    ]);
  }

  async triageQuestion(
    tx: Prisma.TransactionClient,
    answerId: number,
  ): Promise<void> {
    if (!this.enabled) return;
    const { demand } = await tx.triageAnswer.findUniqueOrThrow({
      where: { id: answerId },
      select: { demand: SUBMITTED_DEMAND },
    });
    await this.addForOrganization(tx, 'triage_question', demand, {
      key: `triage-question-${answerId}`,
      payload: { title: demand.title, answerId },
    });
  }

  async demandPublished(
    tx: Prisma.TransactionClient,
    demandId: number,
  ): Promise<void> {
    if (!this.enabled) return;
    const demand = await tx.demand.findUniqueOrThrow({
      where: { id: demandId },
      ...SUBMITTED_DEMAND,
    });
    await this.addForOrganization(tx, 'demand_published', demand, {
      key: submissionKey(demand),
      payload: { title: demand.title },
    });
  }

  /** O texto da demanda não vai no e-mail: ele pode ser o motivo da devolução. */
  async demandReturned(
    tx: Prisma.TransactionClient,
    demandId: number,
  ): Promise<void> {
    if (!this.enabled) return;
    const demand = await tx.demand.findUniqueOrThrow({
      where: { id: demandId },
      ...SUBMITTED_DEMAND,
    });
    await this.addForOrganization(tx, 'demand_returned', demand, {
      key: submissionKey(demand),
      payload: {},
    });
  }

  /** A automática tem texto próprio: não foi o L.E.I. que indicou. */
  async invited(
    tx: Prisma.TransactionClient,
    invitationId: number,
  ): Promise<void> {
    if (!this.enabled) return;
    const { demand, professor, professorId, automatic } =
      await tx.demandInvitation.findUniqueOrThrow({
        where: { id: invitationId },
        select: {
          automatic: true,
          professorId: true,
          professor: { select: { userId: true } },
          demand: { select: { id: true, title: true } },
        },
      });
    await this.add(tx, [
      {
        kind: automatic ? 'automatic_invitation' : 'invitation',
        userId: professor.userId,
        key: `invitation-${invitationId}`,
        payload: {
          title: demand.title,
          path: teacherPath.demand(demand.id),
          ...(automatic && { invitationId, professorId }),
        },
      },
    ]);
  }

  /** Quem pediu "Avise-me" numa demanda que passou a ter lugar é avisado. */
  async seatsOpened(
    tx: Prisma.TransactionClient,
    demandIds: number[],
    cause: string,
  ): Promise<void> {
    if (!this.enabled || demandIds.length === 0) return;
    const watchers = await tx.demandWatcher.findMany({
      where: {
        demandId: { in: demandIds },
        demand: { stage: EtapaSubmissao.PUBLICADA },
      },
      select: {
        demandId: true,
        demand: { select: { title: true } },
        professor: { select: { userId: true } },
      },
    });
    await this.add(
      tx,
      watchers.map(({ demandId, demand, professor }) => ({
        kind: 'seat_opened',
        userId: professor.userId,
        key: `demand-${demandId}-${cause}`,
        payload: { title: demand.title, path: teacherPath.demand(demandId) },
      })),
    );
  }

  /** Etapas vencidas há pouco, de propostas aceitas e projetos não encerrados. */
  async overdueSteps(db: Prisma.TransactionClient, now: Date): Promise<void> {
    if (!this.enabled) return;
    // `dueAt` guarda o dia na data UTC, como o calendário.
    const today = new Date(`${recifeDay(now)}T00:00:00Z`);
    const milestones = await db.projectMilestone.findMany({
      where: {
        doneAt: null,
        dueAt: {
          gte: new Date(today.getTime() - OVERDUE_WINDOW_DAYS * DAY_MS),
          lt: today,
        },
        project: COUNTING_PROJECT,
      },
      select: {
        id: true,
        step: true,
        dueAt: true,
        project: {
          select: {
            id: true,
            stage: true,
            demand: { select: { title: true } },
            course: TEACHERS_OF_COURSE,
          },
        },
      },
    });

    await this.add(
      db,
      milestones.flatMap(({ id, step, dueAt, project }) =>
        teachersOf(project.course).map((userId) => ({
          kind: 'step_overdue' as const,
          userId,
          key: `milestone-${id}`,
          payload: {
            milestoneId: id,
            dueAt: dueAt.toISOString(),
            title: project.demand.title,
            path: teacherPath.project(project.id),
            step: STEP_NAMES[step],
            due: toDay(dueAt).split('-').reverse().join('/'),
            registered: isRegistered(project),
          },
        })),
      ),
    );
  }

  /**
   * Na hora do envio. `recalculating`: o match da indicação está sendo refeito,
   * e só depois dele se sabe se ela vale.
   */
  async standing(
    prisma: PrismaService,
    kind: string,
    payload: NoticePayload,
  ): Promise<'valid' | 'stale' | 'recalculating'> {
    return prisma.$transaction(
      async (tx) => {
        if (!(await this.isStale(tx, kind, payload))) return 'valid';
        const awaiting =
          kind === 'automatic_invitation' &&
          (await isAwaitingMatch(
            tx,
            payload.professorId!,
            payload.invitationId!,
          ));
        return awaiting ? 'recalculating' : 'stale';
      },
      // Uma só fotografia: o match pode gravar entre uma consulta e outra
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /** O que o aviso diz pode ter deixado de valer enquanto ele esperava. */
  async isStale(
    db: Prisma.TransactionClient,
    kind: string,
    payload: NoticePayload,
  ): Promise<boolean> {
    const { projectId, milestoneId, dueAt, demandId, answerId } = payload;
    if (kind === 'automatic_invitation') {
      const visible = await visibleAutomaticInvitations(
        db,
        payload.professorId!,
      );
      return !visible.has(payload.invitationId!);
    }
    // O mesmo envio, de uma organização que continua na plataforma.
    const submission = {
      submittedAt: payload.submittedAt,
      partner: { accountDeletedAt: null },
    } satisfies Prisma.DemandWhereInput;

    if (kind === 'triage_question') {
      const unanswered = await db.triageAnswer.count({
        where: {
          id: answerId,
          answer: null,
          demand: { ...submission, stage: EtapaSubmissao.AJUSTE_PEDIDO },
        },
      });
      return unanswered === 0;
    }
    if (kind === 'demand_returned') {
      const waiting = await db.demand.count({
        where: {
          ...submission,
          id: demandId,
          stage: EtapaSubmissao.AJUSTE_PEDIDO,
        },
      });
      return waiting === 0;
    }
    if (kind === 'demand_published') {
      const published = await db.demand.count({
        where: {
          ...submission,
          id: demandId,
          stage: EtapaSubmissao.PUBLICADA,
        },
      });
      return published === 0 || !(await demandHasSeat(db, demandId!));
    }
    if (kind === 'proposal_received') {
      const waiting = await db.project.count({
        where: { id: projectId, stage: EstagioProjeto.ENVIADA },
      });
      return waiting === 0;
    }
    // Desistência, encerramento ou registro mudam o que o texto afirma.
    if (kind === 'organization_left_project') {
      const unchanged = await db.project.count({
        where: {
          AND: [
            COUNTING_PROJECT,
            {
              id: projectId,
              stage: payload.registered
                ? EstagioProjeto.REGISTRADA
                : EstagioProjeto.EM_NEGOCIACAO,
            },
          ],
        },
      });
      return unchanged === 0;
    }
    if (kind === 'step_overdue') {
      const pending = await db.projectMilestone.count({
        where: {
          id: milestoneId,
          doneAt: null,
          // Adiada, a etapa volta a ser avisada se vencer de novo.
          dueAt: { lte: dueAt },
          project: COUNTING_PROJECT,
        },
      });
      return pending === 0;
    }
    return false;
  }

  async purge(db: Prisma.TransactionClient, now: Date): Promise<void> {
    const limit = new Date(now.getTime() - RETENTION_DAYS * DAY_MS);
    await db.emailNotice.deleteMany({
      where: { OR: [{ sentAt: { lt: limit } }, { failedAt: { lt: limit } }] },
    });
  }

  private async addForOrganization(
    tx: Prisma.TransactionClient,
    kind: NoticeKind,
    demand: SubmittedDemand,
    { key, payload }: { key: string; payload: Partial<NoticePayload> },
  ): Promise<void> {
    await this.add(tx, [
      {
        kind,
        userId: demand.partner.userId,
        key,
        payload: {
          ...payload,
          path: organizationPath(demand.id),
          demandId: demand.id,
          submittedAt: demand.submittedAt?.toISOString(),
        },
      },
    ]);
  }

  /** Conta excluída não entra na fila, nem a anonimizada que continua existindo. */
  private async add(
    db: Prisma.TransactionClient,
    notices: Notice[],
  ): Promise<void> {
    if (notices.length === 0) return;
    const active = await db.user.findMany({
      where: {
        id: { in: notices.flatMap(({ userId }) => userId ?? []) },
        NOT: { email: { endsWith: DELETED_EMAIL_DOMAIN } },
      },
      select: { id: true },
    });
    const activeIds = new Set(active.map(({ id }) => id));
    const now = new Date();
    const data = notices.flatMap(({ kind, userId, key, payload }) =>
      userId === null || !activeIds.has(userId)
        ? []
        : [
            {
              kind,
              userId,
              dedupeKey: `${kind}:${key}:${userId}`,
              payload: { ...payload },
              createdAt: now,
              nextAttemptAt: now,
            },
          ],
    );
    if (data.length > 0) {
      await db.emailNotice.createMany({ data, skipDuplicates: true });
    }
  }
}
