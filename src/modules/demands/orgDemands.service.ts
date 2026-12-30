import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  EstagioProjeto,
  EtapaSubmissao,
  EtapaProjeto,
  NivelCurso,
  ViabilidadeEscopo,
  AdocaoResultado,
  Demand,
  Partner,
  TipoRevisao,
  Prisma,
  Professor,
  Project,
  ProjectMilestone,
  Course,
  Skill,
  Reference,
  DemandQuestion,
  TriageAnswer,
} from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { isDeletedEmail } from '../../common/utils/deletedAccount';
import { parseUserId } from '../../common/utils/parseUserId';
import { toPartnerTypeLabel } from '../../common/mappers/partnerType.mapper';
import { recifeDay, recifeTime, toDay } from '../../common/utils/recifeDay';
import { PrismaService } from '../../database/prisma.service';
import { Notices } from '../notices/notices.service';
import {
  countsTowardLimit,
  hasSeat,
  isLinked,
  PARTNER_LOAD,
  PartnerLoad,
  slotsLeft,
} from '../projects/projects.rules';
import {
  lockOrganization,
  lockOrganizations,
} from '../projects/projects.locks';
import { StageFields, toStageFields } from '../projects/projects.stages';
import { TechnicalTextQueue } from '../technicalText/technicalTextQueue.service';
import { TriageQueue } from '../triage/triageQueue.service';
import { CLARIFICATIONS, toClarifications } from './clarifications';
import { CONSENT_VERSION } from './consent';
import { problemFromText, titleFromText } from './demandText';
import { SaveDraftDto } from './dto/saveDraft.dto';
import { SubmitDemandDto } from './dto/submitDemand.dto';
import { ClarificationDto } from './types';
import { DemandDraftDto } from './dto/demandDraft.dto';

export type SubmissionStage = 'draft' | 'in-review' | 'needs-changes';
export type OrgDemandStage = SubmissionStage | 'open' | 'in-project';

export interface SubmissionReview {
  note: string;
  by: string;
  at: string;
  kind: 'question' | 'blocked';
}

export interface OrganizationRef {
  id: string;
  name: string;
  type: string;
  logo?: string;
}

export interface ReferenceData {
  name: string;
  description: string;
  url: string;
}

export interface DemandSubmission {
  id: string;
  organization: OrganizationRef;
  stage: SubmissionStage;
  updatedAt: string;
  submittedAt?: string;
  review?: SubmissionReview;
  title: string;
  problem: string;
  description: string;
  affectedPublic: string;
  expectedOutcome: string;
  skills: string[];
  constraints: string[];
  meetingCadence: string;
  offers: string[];
  references: ReferenceData[];
  clarifications: ClarificationDto[];
}

export interface OrgDemandSummary {
  id: string;
  title: string;
  problem: string;
  description: string;
  stage: OrgDemandStage;
  date: string;
  unanswered: number;
  projectIds: string[];
  projects: OrgProjectSummary[];
  /** Só em demanda publicada: se ainda há lugar para mais uma turma. */
  onMenu?: boolean;
  proposals: OrgProposalSummary[];
  review?: SubmissionReview;
  archived?: boolean;
}

export interface QuestionReply {
  id: string;
  text: string;
  at: string;
  time: string;
  by: string;
}

export interface QuestionView {
  id: string;
  teacherName: string;
  mine: boolean;
  askedAt: string;
  askedTime: string;
  text: string;
  replies: QuestionReply[];
}

export interface DemandView {
  id: string;
  organization: OrganizationRef;
  title: string;
  problem: string;
  description: string;
  affectedPublic: string;
  skills: string[];
  level: 'intro' | 'intermediate' | 'advanced';
  constraints: string[];
  scopeFit: 'fits' | 'needs-cut';
  scopeNote: string;
  expectedOutcome: string;
  meetingCadence: string;
  offers: string[];
  publishedAt: string;
  /** `full`: fora do cardápio, sem lugar para mais turmas. */
  status: 'open' | 'full';
  watching: boolean;
  references: ReferenceData[];
  questions: QuestionView[];
  clarifications: ClarificationDto[];
}

export interface MilestoneView {
  id: 'plan' | 'kickoff' | 'sigaa' | 'midterm' | 'final' | 'closing';
  dueAt: string;
  doneAt?: string;
}

export interface ProjectOutcomeView {
  summary: string;
  adoption: 'in-use' | 'partial' | 'not-used';
}

/** Proposta esperando resposta. O contato do docente só vem depois do aceite. */
export interface OrgProposalSummary {
  id: string;
  demandId: string;
  teacherName: string;
  disciplineName: string;
  semester: string;
  teams: number;
  message?: string;
  createdAt: string;
  /** Lugares livres antes deste aceite; ausente sem limite definido. */
  slotsLeft?: number;
}

export interface OrgProjectSummary extends StageFields {
  id: string;
  demandId: string;
  title: string;
  disciplineName: string;
  semester: string;
  teams: number;
  teacherName: string;
  createdAt: string;
  milestones: MilestoneView[];
  outcome?: ProjectOutcomeView;
}

export type OrgDemandDetail =
  | { kind: 'submission'; stage: OrgDemandStage; submission: DemandSubmission }
  | {
      kind: 'published';
      stage: OrgDemandStage;
      demand: DemandView;
      projects: OrgProjectSummary[];
      onMenu: boolean;
      proposals: OrgProposalSummary[];
    };

/** Projetos da demanda como a organização os vê, do mais recente ao mais antigo. */
const ORG_PROJECTS = {
  include: {
    milestones: { orderBy: { id: 'asc' as const } },
    course: {
      include: {
        professor: { include: { user: { select: { email: true } } } },
        coTeachers: {
          include: { professor: true },
          orderBy: { professorId: 'asc' as const },
        },
      },
    },
  },
  orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
} satisfies Prisma.Demand$projectsArgs;

type ProposalCourse = Course & {
  professor?: (Professor & { user?: { email: string } | null }) | null;
  coTeachers?: { professor?: Professor | null }[];
};

/** Quem assina a proposta: se o responsável saiu, o co-docente que continua. */
function presentingTeacherName(course?: ProposalCourse | null): string {
  const owner = course?.professor;
  const departed = owner?.user && isDeletedEmail(owner.user.email);
  const colleague = course?.coTeachers?.[0]?.professor;
  return (departed && colleague?.name) || owner?.name || '';
}

const SUBMISSION_LIMITS = {
  title: 80,
  problem: 220,
  description: 2000,
  affectedPublic: 160,
  expectedOutcome: 600,
  meetingCadence: 120,
  offer: 200,
  maxOffers: 6,
  maxReferences: 3,
  answer: 1000,
} as const;

const CLASS_LIMIT_REQUIRED =
  'Definam com quantas turmas querem trabalhar ao mesmo tempo antes de enviar a demanda.';

/** Dentro deste prazo, um envio igual é o mesmo envio. */
const RESEND_WINDOW_MS = 10 * 60 * 1000;

/** O que sai de `cleanDraft`: só o que veio no pedido, já aparado. */
interface CleanDraft {
  title?: string;
  problem?: string;
  description?: string;
  affectedPublic?: string;
  expectedOutcome?: string;
  skills?: string[];
  constraints?: string[];
  meetingCadence?: string;
  offers?: string[];
  references?: ReferenceData[];
}

function toReview(demand: Demand): SubmissionReview | undefined {
  if (demand.stage !== EtapaSubmissao.AJUSTE_PEDIDO || !demand.reviewNote) {
    return undefined;
  }
  return {
    note: demand.reviewNote,
    by: demand.reviewedBy ?? 'L.E.I.',
    at: recifeDay(demand.reviewedAt ?? demand.updatedAt),
    kind: demand.reviewKind === TipoRevisao.BARRADA ? 'blocked' : 'question',
  };
}

@Injectable()
export class OrgDemandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly triageQueue: TriageQueue,
    private readonly technicalTextQueue: TechnicalTextQueue,
    private readonly notices: Notices,
  ) {}

  async getPartner(userId: string | number): Promise<Partner> {
    const parsedId =
      typeof userId === 'number' ? userId : parseInt(String(userId), 10);
    if (isNaN(parsedId)) {
      throw new UnauthorizedException('Identificador de usuário inválido.');
    }

    const partner = await this.prisma.partner.findUnique({
      where: { userId: parsedId },
    });

    if (!partner) {
      throw new ForbiddenException(
        'Organização parceira não encontrada para este usuário.',
      );
    }

    return partner;
  }

  async listDemands(userId: string): Promise<OrgDemandSummary[]> {
    const partner = await this.getPartner(userId);

    const demands = await this.prisma.demand.findMany({
      where: { partnerId: partner.id },
      include: {
        skills: { include: { skill: true } },
        references: true,
        questions: true,
        projects: ORG_PROJECTS,
      },
      orderBy: { updatedAt: 'desc' },
    });

    const partnerLoad = await this.getLoad(partner.id);
    const summaries = demands.map((demand) =>
      this.toOrgDemandSummary(demand, partnerLoad),
    );

    return summaries.sort((a, b) => b.date.localeCompare(a.date));
  }

  async listQuestionDemands(userId: string): Promise<DemandView[]> {
    const partner = await this.getPartner(userId);

    const demands = await this.prisma.demand.findMany({
      where: {
        partnerId: partner.id,
        stage: EtapaSubmissao.PUBLICADA,
        questions: { some: {} },
      },
      include: {
        partner: true,
        skills: { include: { skill: true } },
        references: true,
        questions: {
          include: { teacher: true },
          orderBy: { askedAt: 'asc' },
        },
      },
    });

    const partnerLoad = await this.getLoad(partner.id);
    const mapped = demands.map((d) => this.toPublishedDemand(d, partnerLoad));

    return mapped.sort((a, b) => {
      const aUnanswered = a.questions.filter(
        (q) => q.replies.length === 0,
      ).length;
      const bUnanswered = b.questions.filter(
        (q) => q.replies.length === 0,
      ).length;

      if (bUnanswered > 0 !== aUnanswered > 0) {
        return (bUnanswered > 0 ? 1 : 0) - (aUnanswered > 0 ? 1 : 0);
      }

      const aLastStamp = this.getLatestQuestionMovement(a);
      const bLastStamp = this.getLatestQuestionMovement(b);
      return bLastStamp.localeCompare(aLastStamp);
    });
  }

  async getDemand(userId: string, id: string): Promise<OrgDemandDetail> {
    const partner = await this.getPartner(userId);
    const demandId = parseInt(id, 10);
    if (isNaN(demandId)) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    const demand = await this.prisma.demand.findFirst({
      where: { id: demandId, partnerId: partner.id },
      include: {
        partner: true,
        skills: { include: { skill: true } },
        references: true,
        questions: {
          include: { teacher: true },
          orderBy: { askedAt: 'asc' },
        },
        triageAnswers: CLARIFICATIONS,
        projects: ORG_PROJECTS,
      },
    });

    if (!demand) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    if (demand.stage === EtapaSubmissao.RASCUNHO) {
      return {
        kind: 'submission',
        stage: 'draft',
        submission: this.toDemandSubmission(demand, partner),
      };
    }

    if (demand.stage === EtapaSubmissao.EM_TRIAGEM) {
      return {
        kind: 'submission',
        stage: 'in-review',
        submission: this.toDemandSubmission(demand, partner),
      };
    }

    if (demand.stage === EtapaSubmissao.AJUSTE_PEDIDO) {
      return {
        kind: 'submission',
        stage: 'needs-changes',
        submission: this.toDemandSubmission(demand, partner),
      };
    }

    // EtapaSubmissao.PUBLICADA
    const partnerLoad = await this.getLoad(partner.id);
    const summary = this.toOrgDemandSummary(demand, partnerLoad);
    return {
      kind: 'published',
      stage: summary.stage,
      demand: this.toPublishedDemand(demand, partnerLoad),
      projects: summary.projects,
      onMenu: hasSeat(partnerLoad, demand.id),
      proposals: summary.proposals,
    };
  }

  async saveDraft(
    userId: string,
    dto: SaveDraftDto,
  ): Promise<DemandSubmission> {
    const partner = await this.getPartner(userId);
    const draft = this.cleanDraft(dto.draft);

    return this.writeAsOrganization(userId, partner, async (tx) => {
      const demandId = await this.writeDraft(tx, partner, dto.id, draft);
      return this.loadSubmission(tx, demandId, partner);
    });
  }

  async submitForReview(
    userId: string,
    dto: SubmitDemandDto,
  ): Promise<DemandSubmission> {
    const partner = await this.getPartner(userId);
    const draft = this.cleanDraft(dto.draft);

    const submission = await this.writeAsOrganization(
      userId,
      partner,
      async (tx) => {
        if (!dto.id) {
          const sentBefore = await this.findSameSubmission(tx, partner, draft);
          if (sentBefore) {
            return this.loadSubmission(tx, sentBefore, partner);
          }
        }
        const demandId = await this.writeDraft(tx, partner, dto.id, draft);
        await this.requireClassLimit(tx, partner);
        await this.recordSubmission(tx, demandId);
        await this.startTriage(tx, demandId, partner);
        return this.loadSubmission(tx, demandId, partner);
      },
    );
    this.triageQueue.wake();
    return submission;
  }

  async answerTriage(
    userId: string,
    id: string,
    text: string,
  ): Promise<DemandSubmission> {
    const partner = await this.getPartner(userId);
    const demandId = parseInt(id, 10);
    if (isNaN(demandId)) {
      throw new NotFoundException('Demanda não encontrada.');
    }
    const answer = text.trim();
    if (!answer) {
      throw new BadRequestException('Escreva a resposta.');
    }

    const submission = await this.writeAsOrganization(
      userId,
      partner,
      async (tx) => {
        const demand = await this.lockOwnDemand(tx, partner, demandId);
        // Demanda devolvida antes de existir o tipo conta como pergunta.
        if (
          demand.stage !== EtapaSubmissao.AJUSTE_PEDIDO ||
          demand.reviewKind === TipoRevisao.BARRADA ||
          !demand.reviewNote
        ) {
          throw new BadRequestException('Não há pergunta esperando resposta.');
        }

        await this.recordAnswer(tx, demandId, demand.reviewNote, answer);
        await this.recordSubmission(tx, demandId);
        await this.startTriage(tx, demandId, partner);
        return this.loadSubmission(tx, demandId, partner);
      },
    );
    this.triageQueue.wake();
    return submission;
  }

  async deleteDraft(userId: string, id: string): Promise<{ id: string }> {
    const partner = await this.getPartner(userId);
    const demandId = parseInt(id, 10);
    if (isNaN(demandId)) {
      throw new BadRequestException('ID inválido.');
    }

    await this.writeAsOrganization(userId, partner, async (tx) => {
      const demand = await this.lockOwnDemand(tx, partner, demandId);
      if (demand.stage !== EtapaSubmissao.RASCUNHO) {
        throw new BadRequestException('Só rascunho pode ser excluído.');
      }
      await tx.demand.delete({ where: { id: demandId } });
    });

    return { id: String(demandId) };
  }

  async answerQuestion(
    userId: string,
    demandIdStr: string,
    questionIdStr: string,
    text: string,
  ): Promise<DemandView> {
    const partner = await this.getPartner(userId);
    const demandId = parseInt(demandIdStr, 10);
    const questionId = parseInt(questionIdStr, 10);

    if (isNaN(demandId) || isNaN(questionId)) {
      throw new BadRequestException('IDs inválidos.');
    }

    const answer = text?.trim();
    if (!answer) {
      throw new BadRequestException('Escreva a resposta.');
    }

    if (answer.length > SUBMISSION_LIMITS.answer) {
      throw new BadRequestException(
        `A resposta passa de ${SUBMISSION_LIMITS.answer} caracteres. Divida em duas mensagens.`,
      );
    }

    const demand = await this.prisma.demand.findFirst({
      where: { id: demandId, partnerId: partner.id },
    });

    if (!demand) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    const partnerLoad = await this.getLoad(partner.id);
    if (!hasSeat(partnerLoad, demand.id)) {
      throw new BadRequestException(
        'A demanda está fora do cardápio. Com turma aceita, falem direto com o docente.',
      );
    }

    const question = await this.prisma.demandQuestion.findFirst({
      where: { id: questionId, demandId },
    });

    if (!question) {
      throw new NotFoundException('Pergunta não encontrada.');
    }

    const answeredBy = partner.focalName
      ? `${partner.focalName}, ${partner.name}`
      : partner.name;

    await withActiveAccount(this.prisma, parseUserId(userId), async (tx) => {
      // Quem perguntou pode estar excluindo a conta, e é quem recebe o aviso.
      await lockOrganization(tx, demandId);
      // Regravar o mesmo texto, como num clique duplo, não é resposta nova.
      const { count } = await tx.demandQuestion.updateMany({
        where: {
          id: questionId,
          OR: [{ answerText: null }, { answerText: { not: answer } }],
        },
        data: {
          answerText: answer,
          answeredBy,
          answeredAt: new Date(),
          technicalText: null,
        },
      });
      if (count === 0) return;
      await this.technicalTextQueue.answerSaved(tx, questionId);
      await this.notices.questionAnswered(tx, questionId);
    });
    this.technicalTextQueue.wake();

    const updatedDemand = await this.prisma.demand.findUnique({
      where: { id: demandId },
      include: {
        partner: true,
        skills: { include: { skill: true } },
        references: true,
        questions: {
          include: { teacher: true },
          orderBy: { askedAt: 'asc' },
        },
      },
    });

    return this.toPublishedDemand(updatedDemand!, partnerLoad);
  }

  // ---------------------------------------------------------------------------
  // Helpers e Mapeamentos
  // ---------------------------------------------------------------------------

  /**
   * Conta e depois organização, na ordem de `projects.locks`: a exclusão da
   * conta e a fila da triagem esperam, e um segundo envio enxerga o primeiro.
   */
  private writeAsOrganization<T>(
    userId: string,
    partner: Partner,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return withActiveAccount(this.prisma, parseUserId(userId), async (tx) => {
      await lockOrganizations(tx, [partner.id]);
      return write(tx);
    });
  }

  /** A trava faz um segundo clique esperar e enxergar o que o primeiro gravou. */
  private async lockOwnDemand(
    tx: Prisma.TransactionClient,
    partner: Partner,
    demandId: number,
  ): Promise<Demand> {
    await tx.$queryRaw`SELECT id FROM demands WHERE id = ${demandId} AND "partnerId" = ${partner.id} FOR UPDATE`;
    const demand = await tx.demand.findFirst({
      where: { id: demandId, partnerId: partner.id },
    });
    if (!demand) {
      throw new NotFoundException('Demanda não encontrada.');
    }
    return demand;
  }

  /**
   * Cria ou atualiza o texto. Campo que não veio no pedido fica como está:
   * o formulário não mostra tudo o que uma demanda antiga tem.
   */
  private async writeDraft(
    tx: Prisma.TransactionClient,
    partner: Partner,
    id: string | undefined,
    draft: CleanDraft,
  ): Promise<number> {
    let existing: Demand | undefined;
    if (id) {
      const demandId = parseInt(id, 10);
      if (isNaN(demandId)) {
        throw new BadRequestException('ID inválido.');
      }
      existing = await this.lockOwnDemand(tx, partner, demandId);
      if (existing.stage === EtapaSubmissao.EM_TRIAGEM) {
        throw new BadRequestException(
          'Esta demanda está em análise. Aguarde para mudar o texto.',
        );
      }
      if (existing.stage === EtapaSubmissao.PUBLICADA) {
        throw new BadRequestException(
          'Esta demanda já foi publicada e não pode ser mudada.',
        );
      }
    }

    if (!(draft.description ?? existing?.description)) {
      throw new BadRequestException(
        'Escreva o que acontece hoje antes de guardar.',
      );
    }

    // `undefined` é ignorado pelo Prisma na atualização.
    const data = {
      title: draft.title,
      problem: draft.problem,
      description: draft.description,
      affectedAudience: draft.affectedPublic,
      expectedOutcome: draft.expectedOutcome,
      scopeNote: draft.expectedOutcome,
      meetingCadence: draft.meetingCadence,
      constraints: draft.constraints,
      offers: draft.offers,
    };

    const { id: demandId } = existing
      ? await tx.demand.update({ where: { id: existing.id }, data })
      : await tx.demand.create({
          data: {
            ...data,
            partnerId: partner.id,
            title: draft.title ?? '',
            problem: draft.problem ?? '',
            description: draft.description ?? '',
            affectedAudience: draft.affectedPublic ?? '',
            stage: EtapaSubmissao.RASCUNHO,
          },
        });

    await this.syncSkillsAndReferences(
      tx,
      demandId,
      draft.skills,
      draft.references,
    );
    return demandId;
  }

  /** Lido depois da trava da organização: o `partner` do pedido é anterior. */
  private async requireClassLimit(
    tx: Prisma.TransactionClient,
    partner: Partner,
  ): Promise<void> {
    const { classLimit } = await tx.partner.findUniqueOrThrow({
      where: { id: partner.id },
      select: { classLimit: true },
    });
    if (classLimit === null) {
      throw new BusinessRuleException(CLASS_LIMIT_REQUIRED);
    }
  }

  /** Envio repetido de uma demanda nova, por clique duplo ou nova tentativa. */
  private async findSameSubmission(
    tx: Prisma.TransactionClient,
    partner: Partner,
    draft: CleanDraft,
  ): Promise<number | undefined> {
    const { description, affectedPublic, expectedOutcome, offers } = draft;
    if (
      !description ||
      !affectedPublic ||
      !expectedOutcome ||
      !offers?.length
    ) {
      return undefined;
    }
    const same = await tx.demand.findFirst({
      where: {
        partnerId: partner.id,
        stage: {
          in: [
            EtapaSubmissao.PUBLICADA,
            EtapaSubmissao.EM_TRIAGEM,
            EtapaSubmissao.AJUSTE_PEDIDO,
          ],
        },
        description,
        affectedAudience: affectedPublic,
        expectedOutcome,
        offers: { equals: offers },
        submittedAt: { gte: new Date(Date.now() - RESEND_WINDOW_MS) },
      },
      select: { id: true },
    });
    return same?.id;
  }

  private async recordAnswer(
    tx: Prisma.TransactionClient,
    demandId: number,
    note: string,
    answer: string,
  ): Promise<void> {
    const answered = { answer, answeredAt: new Date() };
    const asked = await tx.triageAnswer.findFirst({
      where: { demandId, answer: null },
      orderBy: { id: 'desc' },
    });
    if (asked) {
      await tx.triageAnswer.update({
        where: { id: asked.id },
        data: answered,
      });
    } else {
      // Devolvida à mão pelo L.E.I., sem passar pela triagem
      await tx.triageAnswer.create({
        data: { demandId, question: note, ...answered },
      });
    }
  }

  /** Vale para todo envio. O consentimento chega validado pelo DTO. */
  private async recordSubmission(
    tx: Prisma.TransactionClient,
    demandId: number,
  ): Promise<void> {
    const now = new Date();
    const demand = await tx.demand.update({
      where: { id: demandId },
      data: {
        submittedAt: now,
        consentAt: now,
        consentVersion: CONSENT_VERSION,
      },
    });
    this.assertComplete(demand);
  }

  private assertComplete(demand: Demand): void {
    const missing: string[] = [];
    if (!demand.description) missing.push('O que acontece hoje?');
    if (!demand.affectedAudience) missing.push('Quem sofre com isso?');
    if (!demand.expectedOutcome) missing.push('O que ajudaria?');
    if (demand.offers.length === 0) {
      missing.push('O que vocês podem oferecer à turma?');
    }
    if (missing.length > 0) {
      throw new BadRequestException(`Falta preencher: ${missing.join(', ')}.`);
    }
  }

  /**
   * Título e frase saem do texto a cada envio, para não mostrar os de uma
   * versão antiga; a triagem escreve os definitivos.
   */
  private async startTriage(
    tx: Prisma.TransactionClient,
    demandId: number,
    partner: Partner,
  ): Promise<void> {
    const demand = await tx.demand.findUniqueOrThrow({
      where: { id: demandId },
    });

    await tx.demandSkill.deleteMany({ where: { demandId } });
    await tx.demand.update({
      where: { id: demandId },
      data: {
        title: titleFromText(demand.description),
        problem: problemFromText(demand.description),
        constraints: [],
        meetingCadence: partner.meetingCadence || demand.meetingCadence,
        stage: EtapaSubmissao.EM_TRIAGEM,
        reviewNote: null,
        reviewKind: null,
        reviewedBy: null,
        reviewedAt: null,
      },
    });
    await this.triageQueue.enqueue(tx, demandId);
  }

  private async loadSubmission(
    tx: Prisma.TransactionClient,
    demandId: number,
    partner: Partner,
  ): Promise<DemandSubmission> {
    const demand = await tx.demand.findUniqueOrThrow({
      where: { id: demandId },
      include: {
        skills: { include: { skill: true } },
        references: true,
        triageAnswers: CLARIFICATIONS,
      },
    });
    return this.toDemandSubmission(demand, partner);
  }

  private async getLoad(partnerId: number): Promise<PartnerLoad> {
    return this.prisma.partner.findUniqueOrThrow({
      where: { id: partnerId },
      select: PARTNER_LOAD,
    });
  }

  /** Apara os textos e confere os limites. Campo ausente continua ausente. */
  private cleanDraft(draft: DemandDraftDto): CleanDraft {
    const unique = (list?: string[]) =>
      list
        ? [...new Set(list.map((item) => item.trim()).filter(Boolean))]
        : undefined;
    const clean = {
      title: draft.title?.trim(),
      problem: draft.problem?.trim(),
      description: draft.description?.trim(),
      affectedPublic: draft.affectedPublic?.trim(),
      expectedOutcome: draft.expectedOutcome?.trim(),
      skills: unique(draft.skills),
      constraints: unique(draft.constraints),
      meetingCadence: draft.meetingCadence?.trim(),
      offers: draft.offers?.map((o) => o.trim()).filter(Boolean),
      references: draft.references
        ?.map((r) => ({
          name: (r.name || '').trim(),
          url: (r.url || '').trim(),
          description: (r.description || '').trim(),
        }))
        .filter((r) => r.name || r.url),
    };

    const textFields = [
      'title',
      'problem',
      'description',
      'affectedPublic',
      'expectedOutcome',
      'meetingCadence',
    ] as const;

    for (const field of textFields) {
      if ((clean[field]?.length ?? 0) > SUBMISSION_LIMITS[field]) {
        throw new BadRequestException(
          'Um dos textos passou do tamanho máximo. Encurte e tente de novo.',
        );
      }
    }

    if ((clean.offers?.length ?? 0) > SUBMISSION_LIMITS.maxOffers) {
      throw new BadRequestException(
        `Liste até ${SUBMISSION_LIMITS.maxOffers} coisas que vocês oferecem.`,
      );
    }

    if (clean.offers?.some((o) => o.length > SUBMISSION_LIMITS.offer)) {
      throw new BadRequestException(
        `Cada coisa que vocês oferecem pode ter até ${SUBMISSION_LIMITS.offer} caracteres.`,
      );
    }

    if ((clean.references?.length ?? 0) > SUBMISSION_LIMITS.maxReferences) {
      throw new BadRequestException(
        `Indique até ${SUBMISSION_LIMITS.maxReferences} referências.`,
      );
    }

    if (
      clean.references?.some(
        (ref) => !ref.name || !/^https?:\/\/\S+\.\S+/.test(ref.url),
      )
    ) {
      throw new BadRequestException(
        'Cada referência precisa de um nome e de um link que comece com http:// ou https://.',
      );
    }

    return clean;
  }

  private async syncSkillsAndReferences(
    tx: Prisma.TransactionClient,
    demandId: number,
    skills: string[] | undefined,
    references: ReferenceData[] | undefined,
  ) {
    if (skills) {
      const skillIds: number[] = [];
      for (const skillName of skills) {
        const skill = await tx.skill.upsert({
          where: { name: skillName },
          update: {},
          create: { name: skillName },
        });
        skillIds.push(skill.id);
      }

      await tx.demandSkill.deleteMany({ where: { demandId } });
      if (skillIds.length > 0) {
        await tx.demandSkill.createMany({
          data: skillIds.map((skillId) => ({ demandId, skillId })),
        });
      }
    }

    if (references) {
      await tx.reference.deleteMany({ where: { demandId } });
      if (references.length > 0) {
        await tx.reference.createMany({
          data: references.map((r) => ({
            demandId,
            name: r.name,
            url: r.url,
            description: r.description || null,
          })),
        });
      }
    }
  }

  private toOrgDemandSummary(
    demand: Demand & {
      skills?: { skill: Skill }[];
      questions?: DemandQuestion[];
      projects: (Project & {
        milestones: ProjectMilestone[];
        course?: (Course & { professor?: Professor | null }) | null;
      })[];
    },
    partnerLoad: PartnerLoad,
  ): OrgDemandSummary {
    let stage: OrgDemandStage;
    let date: string;
    let unanswered = 0;
    let onMenu: boolean | undefined;

    if (demand.stage === EtapaSubmissao.RASCUNHO) {
      stage = 'draft';
      date = recifeDay(demand.updatedAt);
    } else if (demand.stage === EtapaSubmissao.EM_TRIAGEM) {
      stage = 'in-review';
      date = recifeDay(demand.submittedAt ?? demand.updatedAt);
    } else if (demand.stage === EtapaSubmissao.AJUSTE_PEDIDO) {
      stage = 'needs-changes';
      date = recifeDay(demand.reviewedAt ?? demand.updatedAt);
    } else {
      // PUBLICADA
      const openProject = demand.projects.find(countsTowardLimit);
      if (openProject) {
        stage = 'in-project';
        date = recifeDay(
          openProject.createdAt ?? demand.publishedAt ?? demand.updatedAt,
        );
      } else {
        stage = 'open';
        date = recifeDay(demand.publishedAt ?? demand.updatedAt);
      }
      onMenu = hasSeat(partnerLoad, demand.id);
      if (onMenu) {
        unanswered = (demand.questions ?? []).filter(
          (q) => !q.answerText || !q.answerText.trim(),
        ).length;
      }
    }

    const linked = demand.projects.filter(isLinked);

    return {
      id: String(demand.id),
      title: demand.title,
      problem: demand.problem,
      description: demand.description,
      stage,
      date,
      unanswered,
      projectIds: linked.map((project) => String(project.id)),
      projects: linked.map((project) => this.toOrgProjectSummary(project)),
      onMenu,
      proposals: demand.projects
        .filter((project) => project.stage === EstagioProjeto.ENVIADA)
        .map((project) => this.toOrgProposalSummary(project, partnerLoad)),
      review: toReview(demand),
    };
  }

  private toDemandSubmission(
    demand: Demand & {
      skills?: { skill: Skill }[];
      references?: Reference[];
      triageAnswers?: Pick<TriageAnswer, 'question' | 'answer'>[];
    },
    partner: Partner,
  ): DemandSubmission {
    const stageMap: Record<EtapaSubmissao, SubmissionStage> = {
      [EtapaSubmissao.RASCUNHO]: 'draft',
      [EtapaSubmissao.EM_TRIAGEM]: 'in-review',
      [EtapaSubmissao.AJUSTE_PEDIDO]: 'needs-changes',
      [EtapaSubmissao.PUBLICADA]: 'in-review',
    };

    const stage = stageMap[demand.stage] ?? 'draft';

    return {
      id: String(demand.id),
      organization: {
        id: String(partner.id),
        name: partner.name,
        type: toPartnerTypeLabel(partner.type),
        logo: partner.logo ?? undefined,
      },
      stage,
      updatedAt: recifeDay(demand.updatedAt),
      submittedAt: demand.submittedAt
        ? recifeDay(demand.submittedAt)
        : undefined,
      review: toReview(demand),
      title: demand.title,
      problem: demand.problem,
      description: demand.description,
      affectedPublic: demand.affectedAudience,
      expectedOutcome: demand.expectedOutcome ?? '',
      skills: demand.skills?.map((s) => s.skill.name) ?? [],
      constraints: demand.constraints ?? [],
      meetingCadence: demand.meetingCadence ?? '',
      offers: demand.offers ?? [],
      references:
        demand.references?.map((r) => ({
          name: r.name,
          url: r.url,
          description: r.description ?? '',
        })) ?? [],
      clarifications: toClarifications(demand.triageAnswers),
    };
  }

  private toPublishedDemand(
    demand: Demand & {
      partner: Partner;
      skills?: { skill: Skill }[];
      references?: Reference[];
      triageAnswers?: Pick<TriageAnswer, 'question' | 'answer'>[];
      questions?: (DemandQuestion & { teacher?: Professor | null })[];
    },
    partnerLoad: PartnerLoad,
  ): DemandView {
    const levelMap: Record<NivelCurso, 'intro' | 'intermediate' | 'advanced'> =
      {
        [NivelCurso.INICIANTE]: 'intro',
        [NivelCurso.INTERMEDIARIO]: 'intermediate',
        [NivelCurso.AVANCADO]: 'advanced',
      };

    const scopeFitMap: Record<ViabilidadeEscopo, 'fits' | 'needs-cut'> = {
      [ViabilidadeEscopo.CABE_NO_SEMESTRE]: 'fits',
      [ViabilidadeEscopo.APERTADO_EXIGE_RECORTE]: 'needs-cut',
    };

    return {
      id: String(demand.id),
      organization: {
        id: String(demand.partner.id),
        name: demand.partner.name,
        type: toPartnerTypeLabel(demand.partner.type),
        logo: demand.partner.logo ?? undefined,
      },
      title: demand.title,
      problem: demand.problem,
      description: demand.description,
      affectedPublic: demand.affectedAudience,
      skills: demand.skills?.map((s) => s.skill.name) ?? [],
      level: levelMap[demand.level] ?? 'intermediate',
      constraints: demand.constraints ?? [],
      scopeFit: scopeFitMap[demand.scopeFit] ?? 'fits',
      scopeNote: demand.scopeNote ?? demand.expectedOutcome ?? '',
      expectedOutcome: demand.expectedOutcome ?? '',
      meetingCadence: demand.meetingCadence ?? '',
      offers: demand.offers ?? [],
      publishedAt: recifeDay(demand.publishedAt ?? demand.createdAt),
      status: hasSeat(partnerLoad, demand.id) ? 'open' : 'full',
      watching: false,
      references:
        demand.references?.map((r) => ({
          name: r.name,
          url: r.url,
          description: r.description ?? '',
        })) ?? [],
      questions:
        demand.questions?.map((q) => {
          const askedDate = recifeDay(q.askedAt);
          const askedTime = recifeTime(q.askedAt);
          const replies: QuestionReply[] = q.answerText
            ? [
                {
                  id: `${q.id}-r1`,
                  text: q.answerText,
                  at: q.answeredAt ? recifeDay(q.answeredAt) : askedDate,
                  time: q.answeredAt ? recifeTime(q.answeredAt) : askedTime,
                  by: q.answeredBy ?? demand.partner.name,
                },
              ]
            : [];

          return {
            id: String(q.id),
            teacherName: q.teacher?.name ?? 'Docente',
            mine: false,
            askedAt: askedDate,
            askedTime,
            text: q.text,
            replies,
          };
        }) ?? [],
      clarifications: toClarifications(demand.triageAnswers),
    };
  }

  private toOrgProposalSummary(
    project: Project & { course?: ProposalCourse | null },
    partnerLoad: PartnerLoad,
  ): OrgProposalSummary {
    return {
      id: String(project.id),
      demandId: String(project.demandId),
      teacherName: presentingTeacherName(project.course),
      disciplineName: project.course?.name ?? '',
      semester: project.course?.semester ?? '',
      teams: project.teams,
      ...(project.message && { message: project.message }),
      createdAt: recifeDay(project.createdAt),
      slotsLeft: slotsLeft(partnerLoad),
    };
  }

  private toOrgProjectSummary(
    project: Project & {
      milestones?: ProjectMilestone[];
      course?: (Course & { professor?: Professor | null }) | null;
    },
  ): OrgProjectSummary {
    const milestoneStepMap: Record<EtapaProjeto, MilestoneView['id']> = {
      [EtapaProjeto.PLANO]: 'plan',
      [EtapaProjeto.KICKOFF]: 'kickoff',
      [EtapaProjeto.SIGAA]: 'sigaa',
      [EtapaProjeto.PARCIAL]: 'midterm',
      [EtapaProjeto.FINAL]: 'final',
      [EtapaProjeto.ENCERRAMENTO]: 'closing',
    };

    const adoptionMap: Record<
      AdocaoResultado,
      'in-use' | 'partial' | 'not-used'
    > = {
      [AdocaoResultado.EM_USO]: 'in-use',
      [AdocaoResultado.PARCIAL]: 'partial',
      [AdocaoResultado.NAO_USADO]: 'not-used',
    };

    return {
      id: String(project.id),
      demandId: String(project.demandId),
      ...toStageFields(project),
      title: project.title,
      disciplineName: project.course?.name ?? '',
      semester: project.course?.semester ?? '',
      teams: project.teams,
      teacherName: project.course?.professor?.name ?? '',
      createdAt: recifeDay(project.createdAt),
      milestones:
        project.milestones?.map((m) => ({
          id: milestoneStepMap[m.step] ?? 'plan',
          dueAt: toDay(m.dueAt),
          doneAt: m.doneAt ? recifeDay(m.doneAt) : undefined,
        })) ?? [],
      outcome: project.outcomeSummary
        ? {
            summary: project.outcomeSummary,
            adoption: project.outcomeAdoption
              ? (adoptionMap[project.outcomeAdoption] ?? 'in-use')
              : 'in-use',
          }
        : undefined,
    };
  }

  private getLatestQuestionMovement(demand: DemandView): string {
    let latest = `${demand.publishedAt}T00:00`;
    for (const q of demand.questions) {
      const askedStamp = `${q.askedAt}T${q.askedTime}`;
      if (askedStamp > latest) latest = askedStamp;
      for (const r of q.replies) {
        const replyStamp = `${r.at}T${r.time}`;
        if (replyStamp > latest) latest = replyStamp;
      }
    }
    return latest;
  }
}
