import {
  EstagioProjeto,
  EtapaProjeto,
  NivelCurso,
  ParteProjeto,
  Prisma,
} from '@prisma/client';
import { recifeDay } from '../../common/utils/recifeDay';
import { CalendarDates } from '../calendar/courseDates';
import { STEP_ORDER, toEtapa } from './projects.steps';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `leave`: quem pede está excluindo a conta. */
export type ProjectAction =
  'accept' | 'refuse' | 'withdraw' | 'leave' | 'register';

interface Transition {
  from: EstagioProjeto[];
  to: EstagioProjeto;
}

const TRANSITIONS: Record<
  ProjectAction,
  Partial<Record<ParteProjeto, Transition>>
> = {
  accept: {
    [ParteProjeto.ORGANIZACAO]: {
      from: [EstagioProjeto.ENVIADA],
      to: EstagioProjeto.EM_NEGOCIACAO,
    },
  },
  refuse: {
    [ParteProjeto.ORGANIZACAO]: {
      from: [EstagioProjeto.ENVIADA],
      to: EstagioProjeto.RECUSADA,
    },
  },
  withdraw: {
    [ParteProjeto.DOCENTE]: {
      from: [EstagioProjeto.ENVIADA, EstagioProjeto.EM_NEGOCIACAO],
      to: EstagioProjeto.DESISTIDA,
    },
    [ParteProjeto.ORGANIZACAO]: {
      from: [EstagioProjeto.EM_NEGOCIACAO],
      to: EstagioProjeto.DESISTIDA,
    },
  },
  leave: {
    [ParteProjeto.DOCENTE]: {
      from: [EstagioProjeto.ENVIADA, EstagioProjeto.EM_NEGOCIACAO],
      to: EstagioProjeto.DESISTIDA,
    },
    // A turma já aceita continua com o docente.
    [ParteProjeto.ORGANIZACAO]: {
      from: [EstagioProjeto.ENVIADA],
      to: EstagioProjeto.DESISTIDA,
    },
  },
  register: {
    [ParteProjeto.DOCENTE]: {
      from: [EstagioProjeto.EM_NEGOCIACAO],
      to: EstagioProjeto.REGISTRADA,
    },
  },
};

/** Estágio depois da ação, ou `null` quando ela não vale para quem pede. */
export function nextStage(
  stage: EstagioProjeto,
  action: ProjectAction,
  by: ParteProjeto,
): EstagioProjeto | null {
  const transition = TRANSITIONS[action][by];
  return transition?.from.includes(stage) ? transition.to : null;
}

/** Registrado no SIGAA. Quem apaga ou solta projetos decide só por aqui. */
export function isRegistered({ stage }: { stage: EstagioProjeto }): boolean {
  return stage === EstagioProjeto.REGISTRADA;
}

/** Estágios em que a organização aceitou a turma e ninguém desistiu. */
const LINKED_STAGES: EstagioProjeto[] = [
  EstagioProjeto.EM_NEGOCIACAO,
  EstagioProjeto.REGISTRADA,
];

export const LINKED_PROJECT = {
  stage: { in: LINKED_STAGES },
} satisfies Prisma.ProjectWhereInput;

/** O vínculo libera o contato de um lado para o outro. */
export function isLinked({ stage }: { stage: EstagioProjeto }): boolean {
  return LINKED_STAGES.includes(stage);
}

export const CLOSED_PROJECT = {
  stage: EstagioProjeto.REGISTRADA,
  milestones: {
    some: { step: EtapaProjeto.ENCERRAMENTO, doneAt: { not: null } },
  },
} satisfies Prisma.ProjectWhereInput;

/** Projetos que ocupam uma turma no limite da organização. */
export const COUNTING_PROJECT = {
  ...LINKED_PROJECT,
  pausedAt: null,
  NOT: CLOSED_PROJECT,
} satisfies Prisma.ProjectWhereInput;

interface ProjectProgress {
  stage: EstagioProjeto;
  pausedAt: Date | null;
  milestones: { step: EtapaProjeto; doneAt: Date | null }[];
}

export function isClosed(project: ProjectProgress): boolean {
  return (
    isRegistered(project) &&
    project.milestones.some(
      (m) => m.step === EtapaProjeto.ENCERRAMENTO && m.doneAt,
    )
  );
}

/** Mesma regra de `COUNTING_PROJECT`, para projetos já carregados. */
export function countsTowardLimit(project: ProjectProgress): boolean {
  return isLinked(project) && !project.pausedAt && !isClosed(project);
}

/** O que `hasSeat` precisa saber da organização. */
export const PARTNER_LOAD = {
  classLimit: true,
  accountDeletedAt: true,
  demands: {
    select: {
      id: true,
      _count: { select: { projects: { where: COUNTING_PROJECT } } },
    },
  },
} satisfies Prisma.PartnerSelect;

export interface PartnerLoad {
  classLimit: number | null;
  accountDeletedAt: Date | null;
  demands: { id: number; _count: { projects: number } }[];
}

/** Lugares livres no limite da organização; `undefined` sem limite definido. */
export function slotsLeft(partner: PartnerLoad): number | undefined {
  if (partner.classLimit === null) return undefined;
  const taken = partner.demands.reduce(
    (total, demand) => total + demand._count.projects,
    0,
  );
  return Math.max(0, partner.classLimit - taken);
}

/**
 * Diz se a organização pode receber mais uma turma na demanda. O limite soma
 * todas as demandas dela; sem limite definido, vale uma turma por demanda. Quem
 * excluiu a conta não recebe mais ninguém, mesmo com lugar sobrando.
 */
export function hasSeat(partner: PartnerLoad, demandId: number): boolean {
  if (partner.accountDeletedAt) return false;
  const free = slotsLeft(partner);
  if (free !== undefined) return free > 0;
  const demand = partner.demands.find(({ id }) => id === demandId);
  return !demand?._count.projects;
}

/** As turmas do docente, como responsável ou co-docente. */
export function taughtBy(professorId: number) {
  return {
    OR: [{ professorId }, { coTeachers: { some: { professorId } } }],
  } satisfies Prisma.CourseWhereInput;
}

interface ProjectAge {
  id: number;
  createdAt: Date;
  course: { semester: string };
}

/** Ordem do histórico: semestre mais recente primeiro, depois o projeto mais novo. */
export function byMostRecent(a: ProjectAge, b: ProjectAge): number {
  return (
    b.course.semester.localeCompare(a.course.semester) ||
    b.createdAt.getTime() - a.createdAt.getTime() ||
    b.id - a.id
  );
}

const LEVEL_RANK: Record<NivelCurso, number> = {
  [NivelCurso.INICIANTE]: 0,
  [NivelCurso.INTERMEDIARIO]: 1,
  [NivelCurso.AVANCADO]: 2,
};

/** A demanda cabe na turma quando o nível dela não passa do esperado para o curso. */
export function demandFitsCourseLevel(
  demandLevel: NivelCurso,
  courseLevel: NivelCurso,
): boolean {
  return LEVEL_RANK[demandLevel] <= LEVEL_RANK[courseLevel];
}

/** Máximo de equipes que a turma comporta com o tamanho de equipe definido. */
export function maxTeams(enrolledStudents: number, teamSize: number): number {
  return Math.max(1, Math.ceil(enrolledStudents / Math.max(1, teamSize)));
}

/**
 * Prazos das 6 etapas a partir das datas da turma:
 * plano em 7 dias (limitado ao prazo de vínculo), kickoff no ponto médio até o
 * prazo de vínculo, SIGAA no prazo de vínculo, parcial/final nas datas da
 * turma e encerramento no fim do semestre. Aceite antes das aulas conta do
 * início do semestre.
 */
export function computeMilestoneDates(
  now: Date,
  calendar: CalendarDates & { startsAt: Date },
): Record<EtapaProjeto, Date> {
  const deadline = calendar.linkDeadline.getTime();
  const start = Math.max(
    Date.parse(recifeDay(now)),
    calendar.startsAt.getTime(),
  );
  return {
    [EtapaProjeto.PLANO]: new Date(Math.min(start + 7 * DAY_MS, deadline)),
    [EtapaProjeto.KICKOFF]: new Date(start + (deadline - start) / 2),
    [EtapaProjeto.SIGAA]: calendar.linkDeadline,
    [EtapaProjeto.PARCIAL]: calendar.midtermAt,
    [EtapaProjeto.FINAL]: calendar.finalAt,
    [EtapaProjeto.ENCERRAMENTO]: calendar.endsAt,
  };
}

/** Seções do plano oficial do SIGAA, preenchidas inicialmente a partir da demanda e da disciplina. */
export const PLAN_TEMPLATE: { title: string; limit: number }[] = [
  { title: 'Resumo', limit: 1000 },
  { title: 'Justificativa', limit: 2000 },
  { title: 'Objetivos', limit: 2000 },
  { title: 'Metodologia', limit: 3000 },
  { title: 'Resultados esperados', limit: 2000 },
  { title: 'Relação com o ensino e a pesquisa', limit: 2000 },
];

export interface PlanSourceDemand {
  title: string;
  problem?: string | null;
  description?: string | null;
  affectedAudience?: string | null;
  expectedOutcome?: string | null;
  scopeNote?: string | null;
  meetingCadence?: string | null;
}

export interface PlanSourceCourse {
  name?: string | null;
  enrolledStudents?: number | null;
}

const truncate = (value: string, limit: number): string =>
  value.length <= limit ? value : value.slice(0, limit - 1).trimEnd() + '…';

/** Gera o rascunho inicial das 6 seções do plano SIGAA a partir dos dados da demanda e da turma. */
export function buildInitialPlanSections(
  demand: PlanSourceDemand,
  course: PlanSourceCourse,
  teams: number,
): { title: string; limit: number; text: string; order: number }[] {
  const courseName = course.name?.trim() || 'extensão';
  const students = course.enrolledStudents ?? teams * 5;
  const problem = demand.problem?.trim() || demand.title;
  const description = demand.description?.trim() || problem;
  const audience =
    demand.affectedAudience?.trim() ||
    'Comunidade atendida pela organização parceira';
  const expectedOutcome =
    demand.expectedOutcome?.trim() ||
    `Entrega de solução funcional validada junto à organização parceira para "${demand.title}".`;
  const cadence =
    demand.meetingCadence?.trim() || 'reuniões periódicas de acompanhamento';

  const texts = [
    `Projeto de extensão desenvolvido na turma de ${courseName} (${teams} ${teams === 1 ? 'equipe' : 'equipes'}) para atender à demanda "${demand.title}". ${description}`,
    `${problem} Público diretamente impactado: ${audience}.`,
    `Objetivo geral: desenvolver e validar uma solução para "${demand.title}".\n\nObjetivos específicos:\n1. Levantar e validar os requisitos junto ao ponto focal.\n2. Desenvolver e testar a solução em ciclos iterativos.\n3. Documentar e entregar o resultado para uso pela organização.`,
    `Trabalho organizado em ciclos quinzenais com ${cadence}, envolvendo ${students} estudantes distribuídos em ${teams} ${teams === 1 ? 'equipe' : 'equipes'}, com entregas parciais e validação contínua com a organização parceira.`,
    expectedOutcome,
    `Articula os conteúdos de ${courseName} com um problema público e social real, permitindo aos estudantes aplicar engenharia e desenvolvimento de software em contexto de extensão universitária. Beneficiários diretos: ${audience}.`,
  ];

  return PLAN_TEMPLATE.map((section, index) => ({
    ...section,
    text: truncate(texts[index] ?? '', section.limit),
    order: index + 1,
  }));
}

/** Carga horária base, ajustável depois pelo docente. */
export const WORKLOAD_TEMPLATE: {
  activity: string;
  hours: number;
  participants: string;
}[] = [
  {
    activity: 'Reuniões de alinhamento com a organização parceira',
    hours: 10,
    participants: 'Docente e estudantes',
  },
  {
    activity: 'Desenvolvimento da solução',
    hours: 40,
    participants: 'Estudantes',
  },
  {
    activity: 'Entrega, documentação e acompanhamento',
    hours: 10,
    participants: 'Docente e estudantes',
  },
];

export const PANEL_TEXT_LIMIT = 2000;

/** Tudo o que o projeto ganha quando a organização aceita a proposta. */
export function buildAcceptedProject(
  now: Date,
  calendar: CalendarDates & { startsAt: Date },
  demand: PlanSourceDemand,
  course: PlanSourceCourse,
  teams: number,
) {
  const dates = computeMilestoneDates(now, calendar);
  return {
    // O mesmo texto que o docente leu na demanda.
    scope: truncate(
      demand.scopeNote || demand.expectedOutcome || '',
      PANEL_TEXT_LIMIT,
    ),
    startDate: calendar.startsAt,
    endDate: calendar.endsAt,
    milestones: {
      create: STEP_ORDER.map(toEtapa).map((step) => ({
        step,
        dueAt: dates[step],
      })),
    },
    proposalSections: {
      create: buildInitialPlanSections(demand, course, teams),
    },
    workloads: { create: WORKLOAD_TEMPLATE },
  } satisfies Prisma.ProjectUpdateInput;
}
