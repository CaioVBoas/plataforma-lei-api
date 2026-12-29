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
  Prisma,
  Professor,
  Project,
  ProjectMilestone,
  Course,
  Skill,
  Reference,
  DemandQuestion,
} from '@prisma/client';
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
import { lockOrganization } from '../projects/projects.locks';
import { StageFields, toStageFields } from '../projects/projects.stages';
import { SaveDraftDto } from './dto/saveDraft.dto';
import { DemandDraftDto } from './dto/demandDraft.dto';

export type SubmissionStage = 'draft' | 'in-review' | 'needs-changes';
export type OrgDemandStage = SubmissionStage | 'open' | 'in-project';

export interface SubmissionReview {
  note: string;
  by: string;
  at: string;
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
}

export interface OrgDemandSummary {
  id: string;
  title: string;
  problem: string;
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
  meetingCadence: string;
  offers: string[];
  publishedAt: string;
  /** `full`: fora do cardápio, sem lugar para mais turmas. */
  status: 'open' | 'full';
  watching: boolean;
  references: ReferenceData[];
  questions: QuestionView[];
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

@Injectable()
export class OrgDemandsService {
  constructor(
    private readonly prisma: PrismaService,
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
    const clean = this.cleanDraft(dto.draft);

    let demandId: number | undefined;
    if (dto.id) {
      demandId = parseInt(dto.id, 10);
      if (isNaN(demandId)) {
        throw new BadRequestException('ID inválido.');
      }

      const existing = await this.prisma.demand.findFirst({
        where: { id: demandId, partnerId: partner.id },
      });

      if (!existing) {
        throw new NotFoundException('Demanda não encontrada.');
      }

      if (existing.stage === EtapaSubmissao.EM_TRIAGEM) {
        throw new BadRequestException(
          'Esta demanda está na triagem do L.E.I. e não pode ser editada agora.',
        );
      }

      if (existing.stage === EtapaSubmissao.PUBLICADA) {
        throw new BadRequestException(
          'Demanda já publicada não pode ser editada como rascunho.',
        );
      }

      await this.prisma.demand.update({
        where: { id: demandId },
        data: {
          title: clean.title,
          problem: clean.problem,
          description: clean.description,
          affectedAudience: clean.affectedPublic,
          expectedOutcome: clean.expectedOutcome,
          scopeNote: clean.expectedOutcome,
          meetingCadence: clean.meetingCadence,
          constraints: clean.constraints,
          offers: clean.offers,
        },
      });
    } else {
      const created = await this.prisma.demand.create({
        data: {
          partnerId: partner.id,
          title: clean.title,
          problem: clean.problem,
          description: clean.description,
          affectedAudience: clean.affectedPublic,
          expectedOutcome: clean.expectedOutcome,
          scopeNote: clean.expectedOutcome,
          meetingCadence: clean.meetingCadence,
          constraints: clean.constraints,
          offers: clean.offers,
          stage: EtapaSubmissao.RASCUNHO,
        },
      });
      demandId = created.id;
    }

    await this.syncSkillsAndReferences(
      demandId,
      clean.skills,
      clean.references,
    );

    const saved = await this.prisma.demand.findUnique({
      where: { id: demandId },
      include: {
        skills: { include: { skill: true } },
        references: true,
      },
    });

    return this.toDemandSubmission(saved!, partner);
  }

  async submitForReview(
    userId: string,
    dto: SaveDraftDto,
  ): Promise<DemandSubmission> {
    const partner = await this.getPartner(userId);
    const clean = this.cleanDraft(dto.draft);

    const missing: string[] = [];
    if (!clean.title) missing.push('Nome da demanda');
    if (!clean.problem) missing.push('O problema em uma frase');
    if (!clean.description) missing.push('Contexto');
    if (!clean.affectedPublic) missing.push('Quem sente o problema');
    if (!clean.expectedOutcome)
      missing.push('O que ajudaria ao fim do semestre');
    if (!clean.meetingCadence) missing.push('Reuniões com a turma');
    if (!clean.offers || !clean.offers.some((offer) => offer.trim())) {
      missing.push('O que vocês oferecem à turma');
    }

    if (missing.length > 0) {
      throw new BadRequestException(`Falta preencher: ${missing.join(', ')}.`);
    }

    let demandId: number;
    if (dto.id) {
      demandId = parseInt(dto.id, 10);
      if (isNaN(demandId)) {
        throw new BadRequestException('ID inválido.');
      }

      const existing = await this.prisma.demand.findFirst({
        where: { id: demandId, partnerId: partner.id },
      });

      if (!existing) {
        throw new NotFoundException('Demanda não encontrada.');
      }

      if (existing.stage === EtapaSubmissao.EM_TRIAGEM) {
        throw new BadRequestException(
          'Esta demanda já está na triagem do L.E.I.',
        );
      }

      if (existing.stage === EtapaSubmissao.PUBLICADA) {
        throw new BadRequestException(
          'Demanda já publicada não pode ser reenviada para triagem.',
        );
      }

      const now = new Date();
      const data = {
        title: clean.title,
        problem: clean.problem,
        description: clean.description,
        affectedAudience: clean.affectedPublic,
        expectedOutcome: clean.expectedOutcome,
        scopeNote: clean.expectedOutcome,
        meetingCadence: clean.meetingCadence,
        constraints: clean.constraints,
        offers: clean.offers,
        stage: EtapaSubmissao.PUBLICADA,
        submittedAt: now,
        publishedAt: now,
        reviewNote: null,
        reviewedBy: null,
        reviewedAt: null,
      };
      await withActiveAccount(this.prisma, parseUserId(userId), (tx) =>
        tx.demand.update({ where: { id: demandId }, data }),
      );
    } else {
      const now = new Date();
      const data = {
        partnerId: partner.id,
        title: clean.title,
        problem: clean.problem,
        description: clean.description,
        affectedAudience: clean.affectedPublic,
        expectedOutcome: clean.expectedOutcome,
        scopeNote: clean.expectedOutcome,
        meetingCadence: clean.meetingCadence,
        constraints: clean.constraints,
        offers: clean.offers,
        stage: EtapaSubmissao.PUBLICADA,
        submittedAt: now,
        publishedAt: now,
        reviewNote: null,
        reviewedBy: null,
        reviewedAt: null,
      };
      const created = await withActiveAccount(
        this.prisma,
        parseUserId(userId),
        (tx) => tx.demand.create({ data }),
      );
      demandId = created.id;
    }

    await this.syncSkillsAndReferences(
      demandId,
      clean.skills,
      clean.references,
    );

    const saved = await this.prisma.demand.findUnique({
      where: { id: demandId },
      include: {
        skills: { include: { skill: true } },
        references: true,
      },
    });

    return this.toDemandSubmission(saved!, partner);
  }

  async deleteDraft(userId: string, id: string): Promise<{ id: string }> {
    const partner = await this.getPartner(userId);
    const demandId = parseInt(id, 10);
    if (isNaN(demandId)) {
      throw new BadRequestException('ID inválido.');
    }

    const demand = await this.prisma.demand.findFirst({
      where: { id: demandId, partnerId: partner.id },
    });

    if (!demand) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    if (demand.stage !== EtapaSubmissao.RASCUNHO) {
      throw new BadRequestException('Só rascunho pode ser excluído.');
    }

    await this.prisma.demand.delete({
      where: { id: demandId },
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
        },
      });
      if (count > 0) await this.notices.questionAnswered(tx, questionId);
    });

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

  private async getLoad(partnerId: number): Promise<PartnerLoad> {
    return this.prisma.partner.findUniqueOrThrow({
      where: { id: partnerId },
      select: PARTNER_LOAD,
    });
  }

  private cleanDraft(draft: DemandDraftDto) {
    const clean = {
      title: (draft.title || '').trim(),
      problem: (draft.problem || '').trim(),
      description: (draft.description || '').trim(),
      affectedPublic: (draft.affectedPublic || '').trim(),
      expectedOutcome: (draft.expectedOutcome || '').trim(),
      skills: [
        ...new Set((draft.skills || []).map((s) => s.trim()).filter(Boolean)),
      ],
      constraints: [
        ...new Set(
          (draft.constraints || []).map((c) => c.trim()).filter(Boolean),
        ),
      ],
      meetingCadence: (draft.meetingCadence || '').trim(),
      offers: (draft.offers || []).map((o) => o.trim()).filter(Boolean),
      references: (draft.references || [])
        .map((r) => ({
          name: (r.name || '').trim(),
          url: (r.url || '').trim(),
          description: (r.description || '').trim(),
        }))
        .filter((r) => r.name || r.url),
    };

    if (!clean.title) {
      throw new BadRequestException('Dê um nome à demanda antes de salvar.');
    }

    const textFields: (keyof typeof SUBMISSION_LIMITS)[] = [
      'title',
      'problem',
      'description',
      'affectedPublic',
      'expectedOutcome',
      'meetingCadence',
    ];

    for (const field of textFields) {
      const val = clean[field as keyof typeof clean] as string;
      if (val && val.length > SUBMISSION_LIMITS[field]) {
        throw new BadRequestException(
          'Um dos textos passou do tamanho máximo. Encurte e tente de novo.',
        );
      }
    }

    if (clean.offers.length > SUBMISSION_LIMITS.maxOffers) {
      throw new BadRequestException(
        `Liste até ${SUBMISSION_LIMITS.maxOffers} coisas que vocês oferecem.`,
      );
    }

    if (clean.references.length > SUBMISSION_LIMITS.maxReferences) {
      throw new BadRequestException(
        `Indique até ${SUBMISSION_LIMITS.maxReferences} referências.`,
      );
    }

    if (
      clean.references.some(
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
    demandId: number,
    skills: string[],
    references: ReferenceData[],
  ) {
    // 1. Sync Skills
    const skillIds: number[] = [];
    for (const skillName of skills) {
      const skill = await this.prisma.skill.upsert({
        where: { name: skillName },
        update: {},
        create: { name: skillName },
      });
      skillIds.push(skill.id);
    }

    await this.prisma.demandSkill.deleteMany({
      where: { demandId },
    });

    if (skillIds.length > 0) {
      await this.prisma.demandSkill.createMany({
        data: skillIds.map((skillId) => ({ demandId, skillId })),
      });
    }

    // 2. Sync References
    await this.prisma.reference.deleteMany({
      where: { demandId },
    });

    if (references.length > 0) {
      await this.prisma.reference.createMany({
        data: references.map((r) => ({
          demandId,
          name: r.name,
          url: r.url,
          description: r.description || null,
        })),
      });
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

    const review =
      demand.stage === EtapaSubmissao.AJUSTE_PEDIDO && demand.reviewNote
        ? {
            note: demand.reviewNote,
            by: demand.reviewedBy ?? 'L.E.I.',
            at: recifeDay(demand.reviewedAt ?? demand.updatedAt),
          }
        : undefined;

    const linked = demand.projects.filter(isLinked);

    return {
      id: String(demand.id),
      title: demand.title || 'Demanda sem nome',
      problem: demand.problem,
      stage,
      date,
      unanswered,
      projectIds: linked.map((project) => String(project.id)),
      projects: linked.map((project) => this.toOrgProjectSummary(project)),
      onMenu,
      proposals: demand.projects
        .filter((project) => project.stage === EstagioProjeto.ENVIADA)
        .map((project) => this.toOrgProposalSummary(project, partnerLoad)),
      review,
    };
  }

  private toDemandSubmission(
    demand: Demand & {
      skills?: { skill: Skill }[];
      references?: Reference[];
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
      review:
        demand.stage === EtapaSubmissao.AJUSTE_PEDIDO && demand.reviewNote
          ? {
              note: demand.reviewNote,
              by: demand.reviewedBy ?? 'L.E.I.',
              at: recifeDay(demand.reviewedAt ?? demand.updatedAt),
            }
          : undefined,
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
    };
  }

  private toPublishedDemand(
    demand: Demand & {
      partner: Partner;
      skills?: { skill: Skill }[];
      references?: Reference[];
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
