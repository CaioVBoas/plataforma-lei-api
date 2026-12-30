import { NivelCurso, ViabilidadeEscopo } from '@prisma/client';
import { AiFailureReason } from '../ai/ai.service';
import { VocabularySkill } from '../skills/skillVocabulary';

// `type`, e não `interface`: vai para uma coluna Json, que exige índice
export type TriageAnswers = {
  /** O que acontece hoje? */
  today: string;
  /** Quem sofre com isso? */
  affected: string;
  /** O que ajudaria? */
  wouldHelp: string;
  /** O que vocês podem oferecer à turma? */
  canOffer: string;
};

export type TriageClarification = {
  question: string;
  /** `null`: em vez de responder, a organização mudou o texto. */
  answer: string | null;
};

/** Nome da organização, contato e ponto focal não entram aqui: não vão à IA. */
export interface TriageRequest {
  demandId: number | null;
  answers: TriageAnswers;
  clarifications: TriageClarification[];
  /** Quantas perguntas a triagem já fez sobre esta demanda. */
  round: number;
}

export interface IndicatedCourse {
  key: string;
  name: string;
  /** Por que a cadeira serve, em uma frase. */
  reason: string;
  /** Trecho da ementa ou do conteúdo, copiado do catálogo. */
  excerpt: string;
}

export interface TriagedProject {
  title: string;
  headline: string;
  /** Trabalhadas pelas cadeiras indicadas; nunca vazia. */
  skills: VocabularySkill[];
  /** Calculada do período das cadeiras indicadas. */
  level: NivelCurso;
  scopeFit: ViabilidadeEscopo;
  /** O pedaço que cabe no semestre; só quando `scopeFit` pede recorte. */
  scopeCut: string | null;
  /** Da mais para a menos adequada. */
  courses: IndicatedCourse[];
  /** "O que acontece hoje" sem as pessoas encontradas, para o match. */
  anonymousDescription: string;
}

export type PersonalDataKind =
  'NOME' | 'DOCUMENTO' | 'TELEFONE' | 'EMAIL' | 'ENDERECO' | 'SAUDE';

export type BlockKind =
  'FORA_DE_COMPUTACAO' | 'ILEGAL_OU_DANOSO' | 'OFENSIVO' | 'DADO_PESSOAL';

interface TriageAnalysis {
  /** Para a organização, em linguagem simples. */
  reason: string;
  risks: string[];
  constraints: string[];
  /** O tema envolve dado sensível. Só sinaliza, nunca impede a publicação. */
  sensitive: boolean;
  /** O texto da demanda identifica alguém. Vazio quando não há nada. */
  personalData: PersonalDataKind[];
  /**
   * As perguntas recebidas, sem os dados pessoais. A organização não consegue
   * editar uma resposta: guarde estas no lugar, em vez de devolver a demanda.
   */
  clarifications: TriageClarification[];
  promptVersion: string;
  /** Execuções gravadas em `AiRun`: a busca e a decisão. */
  runIds: number[];
  /** Itens que o modelo devolveu e a conferência recusou. */
  discarded: string[];
}

export type TriageDecision =
  | (TriageAnalysis & { decision: 'PUBLICAR'; project: TriagedProject })
  | (TriageAnalysis & {
      decision: 'PERGUNTAR';
      question: { text: string; exampleAnswer: string };
    })
  | (TriageAnalysis & { decision: 'BARRAR'; blockKind: BlockKind });

export type TriageResult =
  | { ok: true; triage: TriageDecision }
  | {
      ok: false;
      step: 'BUSCA' | 'DECISAO';
      reason: AiFailureReason;
      retryAfterMs?: number;
    };
