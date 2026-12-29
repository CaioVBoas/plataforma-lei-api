import { EstagioProjeto, ParteProjeto } from '@prisma/client';

/** Estágio no contrato externo; o banco guarda `EstagioProjeto`. */
export enum ProjectStage {
  SENT = 'sent',
  NEGOTIATING = 'negotiating',
  REGISTERED = 'registered',
  REFUSED = 'refused',
  WITHDRAWN = 'withdrawn',
}

export type ProjectSide = 'teacher' | 'organization';

const STAGE_FROM_DB: Record<EstagioProjeto, ProjectStage> = {
  [EstagioProjeto.ENVIADA]: ProjectStage.SENT,
  [EstagioProjeto.EM_NEGOCIACAO]: ProjectStage.NEGOTIATING,
  [EstagioProjeto.REGISTRADA]: ProjectStage.REGISTERED,
  [EstagioProjeto.RECUSADA]: ProjectStage.REFUSED,
  [EstagioProjeto.DESISTIDA]: ProjectStage.WITHDRAWN,
};

const SIDE_FROM_DB: Record<ParteProjeto, ProjectSide> = {
  [ParteProjeto.DOCENTE]: 'teacher',
  [ParteProjeto.ORGANIZACAO]: 'organization',
};

export const toProjectStage = (stage: EstagioProjeto): ProjectStage =>
  STAGE_FROM_DB[stage];

export const toProjectSide = (side: ParteProjeto): ProjectSide =>
  SIDE_FROM_DB[side];

export interface StageFields {
  stage: ProjectStage;
  message?: string;
  endedAt?: string;
  endedBy?: ProjectSide;
  endReason?: string;
  deliveryConfirmedAt?: string;
  /** Só para a organização e os docentes da turma. */
  deliveryComment?: string;
  /** Registrado no SIGAA, mas sem docente na turma. */
  pausedAt?: string;
}

/** Campos de proposta comuns a toda resposta de projeto. */
export function toStageFields(project: {
  stage: EstagioProjeto;
  message: string | null;
  endedAt: Date | null;
  endedBy: ParteProjeto | null;
  endReason: string | null;
  deliveryConfirmedAt: Date | null;
  deliveryComment: string | null;
  pausedAt: Date | null;
}): StageFields {
  return {
    stage: toProjectStage(project.stage),
    ...(project.message && { message: project.message }),
    ...(project.endedAt && { endedAt: project.endedAt.toISOString() }),
    ...(project.endedBy && { endedBy: toProjectSide(project.endedBy) }),
    ...(project.endReason && { endReason: project.endReason }),
    ...(project.deliveryConfirmedAt && {
      deliveryConfirmedAt: project.deliveryConfirmedAt.toISOString(),
    }),
    ...(project.deliveryComment && {
      deliveryComment: project.deliveryComment,
    }),
    ...(project.pausedAt && { pausedAt: project.pausedAt.toISOString() }),
  };
}
