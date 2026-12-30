import { EstagioProjeto, ParteProjeto } from '@prisma/client';

/** Estágio no contrato externo; o banco guarda `EstagioProjeto`. */
export enum ProjectStage {
  SENT = 'sent',
  NEGOTIATING = 'negotiating',
  REGISTERED = 'registered',
  REFUSED = 'refused',
  WITHDRAWN = 'withdrawn',
}

export type EndedBy = 'teacher' | 'organization';

const STAGE_FROM_DB: Record<EstagioProjeto, ProjectStage> = {
  [EstagioProjeto.ENVIADA]: ProjectStage.SENT,
  [EstagioProjeto.EM_NEGOCIACAO]: ProjectStage.NEGOTIATING,
  [EstagioProjeto.REGISTRADA]: ProjectStage.REGISTERED,
  [EstagioProjeto.RECUSADA]: ProjectStage.REFUSED,
  [EstagioProjeto.DESISTIDA]: ProjectStage.WITHDRAWN,
};

const ENDED_BY_FROM_DB: Record<ParteProjeto, EndedBy> = {
  [ParteProjeto.DOCENTE]: 'teacher',
  [ParteProjeto.ORGANIZACAO]: 'organization',
};

export const toProjectStage = (stage: EstagioProjeto): ProjectStage =>
  STAGE_FROM_DB[stage];

export interface StageFields {
  stage: ProjectStage;
  message?: string;
  endedAt?: string;
  endedBy?: EndedBy;
  endReason?: string;
}

/** Campos de proposta comuns a toda resposta de projeto. */
export function toStageFields(project: {
  stage: EstagioProjeto;
  message: string | null;
  endedAt: Date | null;
  endedBy: ParteProjeto | null;
  endReason: string | null;
}): StageFields {
  return {
    stage: toProjectStage(project.stage),
    ...(project.message && { message: project.message }),
    ...(project.endedAt && { endedAt: project.endedAt.toISOString() }),
    ...(project.endedBy && { endedBy: ENDED_BY_FROM_DB[project.endedBy] }),
    ...(project.endReason && { endReason: project.endReason }),
  };
}
