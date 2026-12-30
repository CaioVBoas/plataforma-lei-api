import {
  EtapaSubmissao,
  Prisma,
  TipoRevisao,
  TriageAnswer,
} from '@prisma/client';
import { Notices } from '../notices/notices.service';
import {
  TriageClarification,
  TriageDecision,
  TriagedProject,
} from './triage.types';

const REVIEWER = 'Análise automática do L.E.I.';
/** Código que o site conhece para "envolve dados sensíveis". */
const SENSITIVE_DATA = 'sensitive-data';

const NO_REVIEW = {
  reviewNote: null,
  reviewKind: null,
  reviewedBy: null,
  reviewedAt: null,
};

/** Grava na demanda o que a triagem decidiu. Só na transação que a travou. */
export async function writeTriage(
  tx: Prisma.TransactionClient,
  notices: Notices,
  demandId: number,
  answers: TriageAnswer[],
  triage: TriageDecision,
): Promise<void> {
  await maskAnswers(tx, answers, triage.clarifications);
  const triageRunId = triage.runIds.at(-1);
  switch (triage.decision) {
    case 'PUBLICAR':
      return publish(tx, notices, demandId, triage, triage.project);
    case 'PERGUNTAR': {
      const { text, exampleAnswer } = triage.question;
      const question = await tx.triageAnswer.create({
        data: { demandId, question: text },
      });
      await sendBack(tx, demandId, {
        triageRunId,
        reviewKind: TipoRevisao.PERGUNTA,
        reviewNote: `${text} Exemplo de resposta: ${exampleAnswer}`,
      });
      return notices.triageQuestion(tx, question.id);
    }
    case 'BARRAR':
      await sendBack(tx, demandId, {
        triageRunId,
        reviewKind: TipoRevisao.BARRADA,
        reviewNote: triage.reason,
      });
      return notices.demandReturned(tx, demandId);
  }
}

/** Só para desenvolver sem chave de IA: a demanda sai sem competências. */
export async function publishAsWritten(
  tx: Prisma.TransactionClient,
  notices: Notices,
  demandId: number,
): Promise<void> {
  await markPublished(tx, notices, demandId, {});
}

/** Toda publicação passa por aqui, com ou sem IA. */
async function markPublished(
  tx: Prisma.TransactionClient,
  notices: Notices,
  demandId: number,
  data: Prisma.DemandUncheckedUpdateInput,
): Promise<void> {
  await tx.demand.update({
    where: { id: demandId },
    data: {
      ...data,
      stage: EtapaSubmissao.PUBLICADA,
      publishedAt: new Date(),
      ...NO_REVIEW,
    },
  });
  await notices.demandPublished(tx, demandId);
}

async function publish(
  tx: Prisma.TransactionClient,
  notices: Notices,
  demandId: number,
  { risks, constraints, sensitive, runIds }: TriageDecision,
  project: TriagedProject,
): Promise<void> {
  const skillIds: number[] = [];
  for (const name of project.skills) {
    const { id } = await tx.skill.upsert({
      where: { name },
      update: {},
      create: { name },
    });
    skillIds.push(id);
  }
  const catalog = await tx.catalogCourse.findMany({
    where: { key: { in: project.courses.map(({ key }) => key) } },
    select: { id: true, key: true },
  });
  const idByKey = new Map(catalog.map(({ id, key }) => [key, id]));

  await markPublished(tx, notices, demandId, {
    title: project.title,
    problem: project.headline,
    level: project.level,
    scopeFit: project.scopeFit,
    scopeNote: project.scopeCut,
    anonymousDescription: project.anonymousDescription,
    constraints: sensitive ? [SENSITIVE_DATA] : [],
    limitations: constraints,
    risks,
    triageRunId: runIds.at(-1),
    skills: {
      deleteMany: {},
      create: skillIds.map((skillId) => ({ skillId })),
    },
    indicatedCourses: {
      deleteMany: {},
      create: project.courses.flatMap(({ key, reason, excerpt }, position) => {
        const catalogCourseId = idByKey.get(key);
        return catalogCourseId
          ? [{ catalogCourseId, position, reason, excerpt }]
          : [];
      }),
    },
  });
}

async function sendBack(
  tx: Prisma.TransactionClient,
  demandId: number,
  review: {
    reviewKind: TipoRevisao;
    reviewNote: string;
    triageRunId: number | undefined;
  },
): Promise<void> {
  await tx.demand.update({
    where: { id: demandId },
    data: {
      ...review,
      reviewedBy: REVIEWER,
      reviewedAt: new Date(),
      stage: EtapaSubmissao.AJUSTE_PEDIDO,
    },
  });
}

/** `masked` vem na ordem de `answers`. */
async function maskAnswers(
  tx: Prisma.TransactionClient,
  answers: TriageAnswer[],
  masked: TriageClarification[],
): Promise<void> {
  for (const [index, { id, answer }] of answers.entries()) {
    if (masked[index].answer !== answer) {
      await tx.triageAnswer.update({
        where: { id },
        data: { answer: masked[index].answer },
      });
    }
  }
}
