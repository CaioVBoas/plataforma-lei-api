import { NivelCurso } from '@prisma/client';
import { AiFailure } from '../ai/ai.service';

export type MatchStrength = 'strong' | 'good' | 'weak';

/**
 * Nome da organização, contato e ponto focal não entram aqui: não vão à IA. O
 * texto deve chegar sem os nomes de pessoas que a triagem encontrou.
 */
export interface MatchDemand {
  id: number | null;
  title: string;
  problem: string;
  description: string;
  skills: string[];
  level: NivelCurso;
}

export interface MatchCourse {
  id: number;
  name: string;
  /** Cadeira do catálogo da turma; sem ela, a ementa é procurada pelo nome. */
  courseKey?: string | null;
  /** Texto do docente sobre a turma. Dá contexto, mas o motivo não o cita. */
  description: string | null;
  skills: string[];
  level: NivelCurso;
}

export interface CourseMatch {
  courseId: number;
  strength: MatchStrength;
  /** Para o docente, até `MAX_REASON_LENGTH` caracteres. */
  reason: string;
  /** O que o motivo cita, já conferido. */
  evidence: { source: 'EMENTA' | 'COMPETENCIA'; quote: string };
}

export interface MatchResult {
  /** Só turmas com match conferido, na ordem recebida. */
  matches: CourseMatch[];
  /** Turmas sem match e o porquê, para o registro. */
  discarded: string[];
  /** `null` quando a IA não foi chamada ou falhou. */
  runId: number | null;
  failure: Pick<AiFailure, 'reason' | 'retryAfterMs'> | null;
}
