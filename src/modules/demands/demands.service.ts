import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EstagioProjeto,
  EtapaSubmissao,
  NivelCurso,
  Prisma,
  TipoParceiro,
  ViabilidadeEscopo,
} from '@prisma/client';
import { withActiveAccount } from '../../common/utils/activeAccount';
import { recifeDay, recifeTime } from '../../common/utils/recifeDay';
import { PrismaService } from '../../database/prisma.service';
import { visibleAutomaticInvitations } from '../matchmaking/automaticInvitations';
import { InvitationThreshold } from '../matchmaking/invitationThreshold';
import { menuRank, SHOWN_STRENGTH } from '../matchmaking/matchStrength';
import { Notices } from '../notices/notices.service';
import {
  byMostRecent,
  CLOSED_PROJECT,
  countsTowardLimit,
  isLinked,
} from '../projects/projects.rules';
import { MOST_RECENT_FIRST } from '../matchmaking/matchScope';
import { CLARIFICATIONS, toClarifications } from './clarifications';
import { lockOrganization } from '../projects/projects.locks';
import { toHistoryOutcome } from '../projects/projects.mapper';
import { toProjectStage } from '../projects/projects.stages';
import {
  demandHasSeat,
  findDemandIdsWithSeat,
} from '../projects/projects.workflow';
import {
  CourseLevelDto,
  DemandConstraintDto,
  DemandDetailDto,
  DemandDto,
  DemandInvitationDto,
  DemandMatchDto,
  DemandQuestionDto,
  DemandStatusDto,
  OrganizationDto,
  OrganizationHistoryEntryDto,
  OrganizationRefDto,
  QuestionReplyDto,
  ReferenceDto,
  ScopeFitDto,
} from './types';

const PARTNER_TYPE_LABELS: Record<TipoParceiro, string> = {
  [TipoParceiro.ORGAO_PUBLICO]: 'Órgão público',
  [TipoParceiro.UNIDADE_UFPE]: 'Unidade da UFPE',
  [TipoParceiro.ORGANIZACAO_SOCIAL_ONG]: 'Organização social',
  [TipoParceiro.EMPRESA]: 'Empresa',
  [TipoParceiro.OUTRO]: 'Outro',
};

const LEVEL_MAP: Record<NivelCurso, CourseLevelDto> = {
  [NivelCurso.INICIANTE]: 'intro',
  [NivelCurso.INTERMEDIARIO]: 'intermediate',
  [NivelCurso.AVANCADO]: 'advanced',
};

const SCOPE_FIT_MAP: Record<ViabilidadeEscopo, ScopeFitDto> = {
  [ViabilidadeEscopo.CABE_NO_SEMESTRE]: 'fits',
  [ViabilidadeEscopo.APERTADO_EXIGE_RECORTE]: 'needs-cut',
};

/** Só para instantes: data pura passa por `toDay`. */
function toIsoDate(date: Date | string | null | undefined): string {
  if (!date) return '';
  const d = typeof date === 'string' ? new Date(date) : date;
  return recifeDay(d);
}

function toClockTime(date: Date | string | null | undefined): string {
  if (!date) return '00:00';
  const d = typeof date === 'string' ? new Date(date) : date;
  return recifeTime(d);
}

export const DEMAND_INCLUDE = {
  partner: {
    include: {
      demands: {
        where: { projects: { some: CLOSED_PROJECT } },
        include: {
          projects: {
            where: CLOSED_PROJECT,
            include: {
              course: {
                include: {
                  professor: true,
                  coTeachers: true,
                },
              },
            },
          },
        },
      },
    },
  },
  skills: {
    include: {
      skill: true,
    },
  },
  references: true,
  triageAnswers: CLARIFICATIONS,
  questions: {
    include: {
      teacher: true,
    },
    orderBy: {
      askedAt: 'asc' as const,
    },
  },
  watchers: true,
  matches: {
    include: {
      course: {
        select: {
          professorId: true,
          coTeachers: true,
          calendar: { select: { isCurrent: true } },
        },
      },
    },
    orderBy: { courseId: 'asc' as const },
  },
  invitations: {
    include: {
      professor: {
        include: {
          user: true,
        },
      },
    },
  },
  projects: {
    include: {
      course: {
        include: {
          coTeachers: true,
        },
      },
      milestones: true,
    },
    orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
  },
} satisfies Prisma.DemandInclude;

export type DemandWithRelations = Prisma.DemandGetPayload<{
  include: typeof DEMAND_INCLUDE;
}>;

export type ProfessorWithUser = Prisma.ProfessorGetPayload<{
  include: { user: true };
}>;

@Injectable()
export class DemandsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: Notices,
    private readonly threshold: InvitationThreshold,
  ) {}

  async getProfessorByUserId(
    userId: string | number,
  ): Promise<ProfessorWithUser | null> {
    const parsed = Number(userId);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return null;
    }
    return this.prisma.professor.findUnique({
      where: { userId: parsed },
      include: { user: true },
    });
  }

  async requireProfessor(userId: string | number): Promise<ProfessorWithUser> {
    const professor = await this.getProfessorByUserId(userId);
    if (!professor) {
      throw new ForbiddenException('Perfil de docente não encontrado.');
    }
    return professor;
  }

  async getMenu(userId?: string): Promise<DemandDto[]> {
    const currentProfessor = userId
      ? await this.getProfessorByUserId(userId)
      : null;

    const withSeat = await findDemandIdsWithSeat(this.prisma);
    const demands = await this.prisma.demand.findMany({
      where: {
        stage: EtapaSubmissao.PUBLICADA,
        id: { in: [...withSeat] },
      },
      include: DEMAND_INCLUDE,
      orderBy: MOST_RECENT_FIRST,
    });
    const invitations = await this.visibleInvitations(
      currentProfessor,
      withSeat,
    );

    // `sort` é estável: no empate, fica a publicação mais recente
    return demands
      .map((demand) =>
        this.mapDemand(demand, currentProfessor, true, invitations),
      )
      .sort(
        (a, b) => menuRank(a.match?.strength) - menuRank(b.match?.strength),
      );
  }

  async getDemand(id: number, userId?: string): Promise<DemandDetailDto> {
    const currentProfessor = userId
      ? await this.getProfessorByUserId(userId)
      : null;

    const demand = await this.prisma.demand.findUnique({
      where: { id },
      include: DEMAND_INCLUDE,
    });

    if (!demand || demand.stage !== EtapaSubmissao.PUBLICADA) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    const mapped = await this.mapWithSeat(demand, currentProfessor);
    return {
      demand: mapped,
      organization: this.mapOrganization(demand.partner),
      ...(mapped.projectId ? { projectId: mapped.projectId } : {}),
    };
  }

  async toggleWatch(id: number, userId: string): Promise<DemandDto> {
    const professor = await this.requireProfessor(userId);

    const demand = await this.prisma.demand.findUnique({
      where: { id },
      include: {
        partner: { select: { accountDeletedAt: true } },
        projects: {
          include: {
            course: { include: { coTeachers: true } },
            milestones: true,
          },
        },
      },
    });

    if (!demand || demand.stage !== EtapaSubmissao.PUBLICADA) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    const key = {
      demandId_professorId: {
        demandId: demand.id,
        professorId: professor.id,
      },
    };
    const existing = await this.prisma.demandWatcher.findUnique({
      where: key,
    });

    // Desmarcar vale em qualquer situação, para o aviso não ficar preso.
    if (existing) {
      await this.prisma.demandWatcher.deleteMany({
        where: { demandId: demand.id, professorId: professor.id },
      });
    } else if (demand.partner.accountDeletedAt) {
      throw new BadRequestException(
        'A organização saiu da plataforma, então esta demanda não volta ao cardápio.',
      );
    } else if (
      !demand.projects.some(
        (project) =>
          countsTowardLimit(project) &&
          this.teaches(project.course, professor.id),
      ) &&
      !(await demandHasSeat(this.prisma, demand.id))
    ) {
      // Num clique duplo, a segunda marcação não pode virar erro.
      await withActiveAccount(this.prisma, professor.userId, (tx) =>
        tx.demandWatcher.createMany({
          data: [{ demandId: demand.id, professorId: professor.id }],
          skipDuplicates: true,
        }),
      );
    } else {
      throw new BadRequestException(
        'O aviso vale só para demandas sem lugar para mais turmas e em que você ainda não tem projeto.',
      );
    }

    const updated = await this.prisma.demand.findUnique({
      where: { id: demand.id },
      include: DEMAND_INCLUDE,
    });

    return this.mapWithSeat(updated as DemandWithRelations, professor);
  }

  async askQuestion(
    id: number,
    userId: string,
    text: string,
  ): Promise<DemandDto> {
    const professor = await this.requireProfessor(userId);
    const trimmed = text?.trim();

    if (!trimmed) {
      throw new BadRequestException('Escreva a pergunta.');
    }

    if (trimmed.length > 500) {
      throw new BadRequestException(
        'A pergunta passa de 500 caracteres. Tente ser mais direto.',
      );
    }

    await withActiveAccount(this.prisma, professor.userId, async (tx) => {
      // A organização pode estar excluindo a conta, e ela é quem recebe o aviso.
      await lockOrganization(tx, id);
      // Lida só depois da trava: estágio e lugar podem ter mudado enquanto esperava.
      const demand = await this.requireAskableDemand(tx, id);
      const question = await tx.demandQuestion.create({
        data: {
          demandId: demand.id,
          teacherId: professor.id,
          authorId: professor.userId,
          text: trimmed,
          askedAt: new Date(),
        },
      });
      await this.notices.questionAsked(tx, question.id);
    });

    const updated = await this.prisma.demand.findUnique({
      where: { id },
      include: DEMAND_INCLUDE,
    });

    return this.mapWithSeat(updated as DemandWithRelations, professor);
  }

  private async visibleInvitations(
    professor: ProfessorWithUser | null,
    withSeat?: Set<number>,
  ): Promise<Set<number>> {
    if (!professor) return new Set();
    return visibleAutomaticInvitations(
      this.prisma,
      professor.id,
      this.threshold.strengths,
      withSeat,
    );
  }

  /** A turma do docente, no semestre atual, que melhor combina. */
  private bestMatch(
    demand: DemandWithRelations,
    professorId: number,
  ): DemandMatchDto | undefined {
    const [best] = (demand.matches ?? [])
      .filter(
        ({
          course,
        }: {
          course: (typeof demand.matches)[number]['course'] | null;
        }) =>
          // O Prisma lê a turma em outra consulta: apagada no meio, vem nula
          course?.calendar?.isCurrent && this.teaches(course, professorId),
      )
      .map(({ courseId, strength, reason }) => ({
        disciplineId: String(courseId),
        strength: SHOWN_STRENGTH[strength],
        reason,
      }))
      .sort((a, b) => menuRank(a.strength) - menuRank(b.strength));
    return best;
  }

  /** Só demanda publicada com lugar para mais uma turma recebe pergunta. Chame com a organização travada. */
  private async requireAskableDemand(db: Prisma.TransactionClient, id: number) {
    const demand = await db.demand.findUnique({ where: { id } });

    if (!demand || demand.stage !== EtapaSubmissao.PUBLICADA) {
      throw new NotFoundException('Demanda não encontrada.');
    }

    if (!(await demandHasSeat(db, demand.id))) {
      throw new BadRequestException(
        'A organização já está com todas as turmas que pode receber. Se você tem projeto com ela, fale pelo contato do projeto.',
      );
    }

    return demand;
  }

  private teaches(
    course: { professorId: number; coTeachers: { professorId: number }[] },
    professorId: number,
  ): boolean {
    return (
      course.professorId === professorId ||
      course.coTeachers.some((ct) => ct.professorId === professorId)
    );
  }

  private async mapWithSeat(
    demand: DemandWithRelations,
    currentProfessor: ProfessorWithUser | null,
  ): Promise<DemandDto> {
    const hasSeat = await demandHasSeat(this.prisma, demand.id);
    return this.mapDemand(
      demand,
      currentProfessor,
      hasSeat,
      await this.visibleInvitations(currentProfessor),
    );
  }

  mapDemand(
    demand: DemandWithRelations,
    currentProfessor: ProfessorWithUser | null,
    hasSeat: boolean,
    visibleAutomatic: Set<number> = new Set(),
  ): DemandDto {
    const status: DemandStatusDto = hasSeat ? 'open' : 'full';

    const watching = Boolean(
      currentProfessor &&
      demand.watchers?.some((w) => w.professorId === currentProfessor.id),
    );

    let invitation: DemandInvitationDto | undefined = undefined;
    // Vêm do mais recente para o mais antigo. O docente nunca sabe das propostas
    // dos outros.
    const mine = currentProfessor
      ? demand.projects.filter((p) =>
          this.teaches(p.course, currentProfessor.id),
        )
      : [];
    const myProject = mine.find(isLinked);
    // Com mais de uma turma: a aceita, depois a enviada, depois as encerradas.
    const myProposal =
      mine.find(countsTowardLimit) ??
      mine.find((p) => p.stage === EstagioProjeto.ENVIADA) ??
      mine.at(0);

    if (currentProfessor && demand.invitations && mine.length === 0) {
      const invitations = demand.invitations.filter(
        (i) => i.professorId === currentProfessor.id,
      );
      // A do L.E.I. vale mais que a automática
      const inv =
        invitations.find((i) => !i.automatic) ??
        invitations.find((i) => visibleAutomatic.has(i.id));
      if (inv) {
        invitation = {
          to: currentProfessor.user?.email || '',
          from: inv.fromName,
          message: inv.message,
          sentAt: toIsoDate(inv.sentAt),
          ...(inv.automatic ? { automatic: true } : {}),
        };
      }
    }
    const match =
      currentProfessor && this.bestMatch(demand, currentProfessor.id);
    // A frase da indicação automática é a do match de hoje
    if (invitation?.automatic && match) invitation.message = match.reason;

    const questions: DemandQuestionDto[] = (demand.questions || []).map((q) => {
      const replies: QuestionReplyDto[] = q.answerText
        ? [
            {
              id: `${q.id}-r1`,
              text: q.answerText,
              at: toIsoDate(q.answeredAt || q.askedAt),
              time: toClockTime(q.answeredAt || q.askedAt),
              ...(q.technicalText ? { technicalText: q.technicalText } : {}),
              by:
                q.answeredBy ||
                (demand.partner?.name
                  ? `${demand.partner.focalName || 'Representante'}, ${demand.partner.name}`
                  : 'Organização Parceira'),
            },
          ]
        : [];

      return {
        id: String(q.id),
        teacherName: q.teacher?.name || 'Docente',
        mine: Boolean(currentProfessor && q.teacherId === currentProfessor.id),
        askedAt: toIsoDate(q.askedAt),
        askedTime: toClockTime(q.askedAt),
        text: q.text,
        replies,
      };
    });

    const references: ReferenceDto[] = (demand.references || []).map((r) => ({
      name: r.name,
      description: r.description || '',
      url: r.url,
    }));

    const skills: string[] = (demand.skills || []).map((s) => s.skill.name);

    const orgType =
      demand.partner?.type && PARTNER_TYPE_LABELS[demand.partner.type]
        ? PARTNER_TYPE_LABELS[demand.partner.type]
        : String(demand.partner?.type || '');

    const organization: OrganizationRefDto = {
      id: String(demand.partnerId),
      name: demand.partner?.name || '',
      type: orgType,
      ...(demand.partner?.logo ? { logo: demand.partner.logo } : {}),
    };

    const level = LEVEL_MAP[demand.level] || 'intermediate';
    const scopeFit = SCOPE_FIT_MAP[demand.scopeFit] || 'fits';

    const mapped: DemandDto = {
      id: String(demand.id),
      organization,
      title: demand.title,
      problem: demand.problem,
      description: demand.description,
      affectedPublic: demand.affectedAudience,
      skills,
      level,
      constraints: (demand.constraints || []) as DemandConstraintDto[],
      scopeFit,
      scopeNote: demand.scopeNote || demand.expectedOutcome || '',
      expectedOutcome: demand.expectedOutcome ?? '',
      meetingCadence: demand.meetingCadence || '',
      offers: demand.offers || [],
      publishedAt: toIsoDate(demand.publishedAt || demand.createdAt),
      status,
      watching,
      references,
      questions,
      clarifications: toClarifications(demand.triageAnswers),
      risks: demand.risks ?? [],
      limitations: demand.limitations ?? [],
      ...(myProject && { projectId: String(myProject.id) }),
      ...(myProposal && {
        myProposal: {
          id: String(myProposal.id),
          stage: toProjectStage(myProposal.stage),
        },
      }),
    };

    if (invitation) {
      mapped.invitation = invitation;
    }
    if (match) {
      mapped.match = match;
    }

    return mapped;
  }

  mapOrganization(partner: DemandWithRelations['partner']): OrganizationDto {
    const history: OrganizationHistoryEntryDto[] = [];
    const closedProjects = (
      partner.demands?.flatMap((d) => d.projects) ?? []
    ).sort(byMostRecent);
    for (const project of closedProjects) {
      history.push({
        title: project.title,
        semester: project.course.semester,
        disciplineName: project.course.name,
        teacherName: project.course.professor?.name || '',
        result: project.outcomeSummary ?? '',
        ...toHistoryOutcome(project),
      });
    }

    const orgType =
      partner.type && PARTNER_TYPE_LABELS[partner.type]
        ? PARTNER_TYPE_LABELS[partner.type]
        : String(partner.type || '');

    return {
      id: String(partner.id),
      name: partner.name,
      type: orgType,
      ...(partner.logo ? { logo: partner.logo } : {}),
      ...(partner.cover ? { cover: partner.cover } : {}),
      location: partner.location || '',
      about: partner.about || '',
      audience: partner.audience || '',
      site: partner.site || '',
      meetingCadence: partner.meetingCadence || '',
      onSiteVisit: partner.onSiteVisit || '',
      history,
    };
  }
}
