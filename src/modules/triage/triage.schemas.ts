import { z } from 'zod';
import { MAX_CANDIDATES } from './triage.prompt';

// Folga sobre os limites pedidos no prompt: passar um pouco não vale nova chamada
const TITLE_LENGTH = 90;
const HEADLINE_LENGTH = 220;
const TEXT_LENGTH = 500;
const MAX_LIST = 6;

const text = (max: number) => z.string().trim().min(1).max(max);

export const searchSchema = z.object({
  people: z.array(
    z.object({
      kind: z.enum(['NOME', 'ENDERECO', 'SAUDE']),
      excerpt: z.string(),
    }),
  ),
  need: text(TEXT_LENGTH),
  candidates: z.array(z.string()).max(MAX_CANDIDATES),
});

const courseSchema = z.object({
  key: z.string(),
  passage: z.int(),
  reason: text(TEXT_LENGTH),
  // Sem enum do vocabulário: o Gemini recusa o schema por excesso de estados
  skills: z.array(z.string()).max(MAX_LIST),
});

/** A ordem dos campos é a ordem em que o modelo escreve: o porquê vem antes. */
const decisionShape = {
  request: text(TEXT_LENGTH).describe(
    'O que a organização pede de verdade, em uma frase',
  ),
  deciding: z
    .object({
      fact: text(TEXT_LENGTH),
      paths: text(TEXT_LENGTH),
      answeredBy: z.string().nullable(),
    })
    .nullable(),
  gap: text(TEXT_LENGTH)
    .nullable()
    .describe(
      'O que falta saber e como isso mudaria o que a turma constrói; null se nada',
    ),
  scopeFit: z.enum(['CABE_NO_SEMESTRE', 'APERTADO_EXIGE_RECORTE']).nullable(),
  blockKind: z
    .enum(['FORA_DE_COMPUTACAO', 'ILEGAL_OU_DANOSO', 'OFENSIVO'])
    .nullable()
    .describe('Só quando a decisão for BARRAR'),
};

const analysisShape = {
  reason: text(TEXT_LENGTH),
  question: z
    .object({ text: text(300), exampleAnswer: text(300) })
    .nullable()
    .describe('Só quando a decisão for PERGUNTAR'),
  title: text(TITLE_LENGTH).nullable(),
  headline: text(HEADLINE_LENGTH).nullable(),
  courses: z.array(courseSchema).max(MAX_LIST),
  scopeCut: text(TEXT_LENGTH).nullable(),
  risks: z.array(text(TEXT_LENGTH)).max(MAX_LIST),
  constraints: z.array(text(TEXT_LENGTH)).max(MAX_LIST),
  sensitive: z.boolean(),
};

export const askingDecisionSchema = z.object({
  ...decisionShape,
  decision: z.enum(['BARRAR', 'PERGUNTAR', 'PUBLICAR']),
  ...analysisShape,
});

/** Sem PERGUNTAR: depois da última rodada, o modelo não tem como escolhê-la. */
export const finalDecisionSchema = z.object({
  ...decisionShape,
  decision: z.enum(['BARRAR', 'PUBLICAR']),
  ...analysisShape,
});

export type SearchOutput = z.output<typeof searchSchema>;
export type DecisionOutput = z.output<typeof askingDecisionSchema>;
