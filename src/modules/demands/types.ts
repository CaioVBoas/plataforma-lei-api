import { ProjectStage } from '../projects/projects.stages';
import { Adoption } from '../projects/projects.steps';

export interface OrganizationRefDto {
  id: string;
  name: string;
  type: string;
  logo?: string;
}

export interface OrganizationHistoryEntryDto {
  title: string;
  semester: string;
  disciplineName: string;
  teacherName: string;
  result: string;
  outcomeAdoption: Adoption | null;
  deliveryConfirmed: boolean;
}

export interface OrganizationDto extends OrganizationRefDto {
  location: string;
  about: string;
  audience: string;
  site: string;
  meetingCadence: string;
  onSiteVisit: string;
  history: OrganizationHistoryEntryDto[];
  cover?: string;
}

export type ScopeFitDto = 'fits' | 'needs-cut';
export type CourseLevelDto = 'intro' | 'intermediate' | 'advanced';
export type DemandConstraintDto = 'on-site' | 'sensitive-data' | 'confidential';

export interface QuestionReplyDto {
  id: string;
  text: string;
  at: string;
  time: string;
  by: string;
  /** Feita por IA. Só para o docente; o original é `text`. */
  technicalText?: string;
}

export interface DemandQuestionDto {
  id: string;
  teacherName: string;
  mine: boolean;
  askedAt: string;
  askedTime: string;
  text: string;
  replies: QuestionReplyDto[];
}

export interface DemandInvitationDto {
  to: string;
  from: string;
  message: string;
  sentAt: string;
  /** Criada pelo match, a partir do limiar configurado, sem pessoa remetente. */
  automatic?: boolean;
}

export interface DemandMatchDto {
  disciplineId: string;
  strength: 'strong' | 'good' | 'weak';
  reason: string;
}

export interface ClarificationDto {
  question: string;
  answer: string;
}

/** `full`: a organização já está com todas as turmas que pode receber. */
export type DemandStatusDto = 'open' | 'full';

export interface MyProposalDto {
  id: string;
  stage: ProjectStage;
}

export interface ReferenceDto {
  name: string;
  description: string;
  url: string;
}

export interface DemandDto {
  id: string;
  organization: OrganizationRefDto;
  title: string;
  problem: string;
  description: string;
  affectedPublic: string;
  skills: string[];
  level: CourseLevelDto;
  constraints: DemandConstraintDto[];
  scopeFit: ScopeFitDto;
  scopeNote: string;
  expectedOutcome: string;
  meetingCadence: string;
  offers: string[];
  publishedAt: string;
  status: DemandStatusDto;
  watching: boolean;
  references: ReferenceDto[];
  questions: DemandQuestionDto[];
  clarifications: ClarificationDto[];
  /** O que pode atrapalhar a turma, segundo a triagem. */
  risks: string[];
  /** Limites que a organização contou, como lugar, horário e equipamento. */
  limitations: string[];
  invitation?: DemandInvitationDto;
  /** A turma do docente que melhor combina; ausente enquanto não há cálculo. */
  match?: DemandMatchDto;
  /** Projeto do próprio docente nesta demanda, já aceito pela organização. */
  projectId?: string;
  /** A do próprio docente: a aceita, senão a enviada, senão a última encerrada. */
  myProposal?: MyProposalDto;
}

export interface DemandDetailDto {
  demand: DemandDto;
  organization: OrganizationDto;
  projectId?: string;
}
