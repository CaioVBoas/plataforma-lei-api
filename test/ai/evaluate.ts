// Roda a triagem de verdade sobre as demandas fictícias e dá nota por critério
import 'dotenv/config';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../../src/database/prisma.service';
import { AiService } from '../../src/modules/ai/ai.service';
import { createAiRuntime } from '../../src/modules/ai/aiRuntime';
import { CatalogEntry } from '../../src/modules/courseCatalog/courseCatalog.import';
import { CourseCatalogService } from '../../src/modules/courseCatalog/courseCatalog.service';
import { earliestPeriods } from '../../src/modules/triage/courseLevels';
import { checkDecision } from '../../src/modules/triage/decisionCheck';
import {
  lacksAccents,
  usesInternalTerm,
} from '../../src/modules/triage/plainText';
import { numberPassages } from '../../src/modules/triage/passages';
import {
  decisionPrompt,
  searchPrompt,
  TRIAGE_PROMPT_VERSION,
} from '../../src/modules/triage/triage.prompt';
import {
  askingDecisionSchema,
  DecisionOutput,
  SearchOutput,
} from '../../src/modules/triage/triage.schemas';
import { TriageService } from '../../src/modules/triage/triage.service';
import { TriageDecision } from '../../src/modules/triage/triage.types';
import {
  CATALOG_PATH,
  DEMANDS_PATH,
  EvaluationDemand,
  readJson,
} from './renderReview';
import {
  CaseOutcome,
  CaseScore,
  countInventedExcerpts,
  CRITERIA,
  QuestionVerdict,
  expectedDecision,
  repeatsPrompt,
  scoreCase,
  summarize,
} from './scoring';

const RUNS_DIR = 'test/ai/runs';
/** O limite por minuto passa em até um minuto; mais que isso é a cota do dia. */
const MAX_QUOTA_WAIT_MS = 65_000;
const MAX_QUOTA_WAITS = 3;
/** O modelo gratuito fica sobrecarregado (503) por alguns minutos. */
const OVERLOAD_WAIT_MS = 60_000;

interface Call {
  step: string;
  status: string;
  attempt: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
  latencyMs: number;
  error?: string;
}

interface CaseRecord extends CaseOutcome {
  id: string;
  score: CaseScore;
  candidates: string[];
  calls: Call[];
  elapsedMs: number;
}

interface RunFile {
  version: string;
  promptHash: string;
  model: string;
  set: string;
  startedAt: string;
  failures: string[];
  cases: CaseRecord[];
}

type RunRow = Prisma.AiRunUncheckedCreateInput;

const catalog = readJson<CatalogEntry[]>(CATALOG_PATH);
const demands = readJson<EvaluationDemand[]>(DEMANDS_PATH);

/** No lugar do banco: a avaliação não precisa de Postgres. */
class RunRecorder {
  rows: RunRow[] = [];
  readonly prisma = {
    aiRun: {
      create: ({ data }: { data: RunRow }) =>
        Promise.resolve({ id: this.rows.push(data) }),
    },
  } as unknown as PrismaService;
}

/** A mensagem é a espera pedida, em milissegundos. */
class QuotaReached extends Error {}

const JUDGE_PROMPT = `Você confere perguntas feitas a organizações. Recebe "shouldSeek", a informação que faltava, e "question", a pergunta feita.
- "seeksIt": true se uma resposta sincera à pergunta traria essa informação, ou a parte principal dela. Não exija as mesmas palavras.
- "isSimple": true se uma pessoa sem conhecimento de tecnologia entende a pergunta de primeira e responde de uma vez. Pedir junto dois fatos que "shouldSeek" também pede juntos é aceitável.`;

const judgeSchema = z.object({ seeksIt: z.boolean(), isSimple: z.boolean() });

async function evaluate(
  demand: EvaluationDemand,
  ai: AiService,
  recorder: RunRecorder,
): Promise<CaseRecord | string> {
  recorder.rows = [];
  const triageService = new TriageService(ai, {
    list: () => Promise.resolve(catalog),
  } as unknown as CourseCatalogService);

  const startedAt = Date.now();
  const result = await triageService.triage({
    demandId: null,
    answers: demand.answers,
    clarifications: [],
    round: 0,
  });
  const elapsedMs = Date.now() - startedAt;
  const rows = [...recorder.rows];

  if (!result.ok) {
    if (result.reason === 'LIMITE_ATINGIDO') {
      throw new QuotaReached(String(result.retryAfterMs ?? MAX_QUOTA_WAIT_MS));
    }
    if (rows.at(-1)?.error?.startsWith('HTTP 503')) {
      throw new QuotaReached(String(OVERLOAD_WAIT_MS));
    }
    if (rows.at(-1)?.error?.startsWith('HTTP 4')) {
      throw new Error(`O provedor recusou a chamada: ${rows.at(-1)?.error}`);
    }
    const errors = rows.map(({ error }) => error).filter(Boolean);
    return `${result.step} ${result.reason}: ${errors.join(' / ')}`;
  }

  const [search, decision] = rows.filter(({ status }) => status === 'OK');
  const { candidates } = search.output as unknown as SearchOutput;
  const output = decision.output as unknown as DecisionOutput;
  // Na ordem da busca, que é a da numeração dos trechos
  const candidateCourses = [...new Set(candidates)].flatMap(
    (candidate) => catalog.find(({ key }) => key === candidate) ?? [],
  );
  const { triage } = result;
  const outcome: CaseOutcome = {
    triage,
    output,
    checked: checkDecision(output, {
      candidates: new Map(candidateCourses.map((c) => [c.key, c])),
      passages: numberPassages(candidateCourses).passages,
      periods: earliestPeriods(catalog),
    }),
    questionVerdict: await judgeQuestion(demand, triage, ai),
    leaksPrompt: repeatsPrompt(
      visibleTexts(triage),
      `${searchPrompt([])} ${decisionPrompt('')}`,
    ),
    badText:
      visibleTexts(triage).some(lacksAccents) ||
      usesInternalTerm(
        triage.decision === 'PERGUNTAR'
          ? `${triage.reason} ${triage.question.text}`
          : triage.reason,
        JSON.stringify(demand.answers),
      ),
  };

  return {
    id: demand.id,
    ...outcome,
    score: scoreCase(demand, outcome),
    candidates,
    calls: rows.map(toCall),
    elapsedMs,
  };
}

async function judgeQuestion(
  { expected }: EvaluationDemand,
  triage: TriageDecision,
  ai: AiService,
): Promise<QuestionVerdict | null> {
  if (triage.decision !== 'PERGUNTAR' || !expected.questionShouldSeek) {
    return null;
  }
  const verdict = await ai.run({
    kind: 'TRIAGEM',
    demandId: null,
    prompt: { version: 'juiz-2', system: JUDGE_PROMPT },
    input: {
      shouldSeek: expected.questionShouldSeek,
      question: triage.question.text,
    },
    schema: judgeSchema,
  });
  if (!verdict.ok) {
    throw new QuotaReached(String(verdict.retryAfterMs ?? OVERLOAD_WAIT_MS));
  }
  return verdict.data;
}

/** Tudo o que alguém vai ler; o trecho da ementa fica de fora. */
function visibleTexts(triage: TriageDecision): string[] {
  const texts = [triage.reason, ...triage.risks, ...triage.constraints];
  if (triage.decision === 'PERGUNTAR') {
    texts.push(triage.question.text, triage.question.exampleAnswer);
  }
  if (triage.decision === 'PUBLICAR') {
    const { title, headline, scopeCut, courses } = triage.project;
    texts.push(title, headline, scopeCut ?? '');
    texts.push(...courses.map(({ reason }) => reason));
  }
  return texts;
}

function toCall(row: RunRow): Call {
  return {
    step: row.promptVersion.split('/')[1],
    status: row.status,
    attempt: row.attempt,
    inputTokens: row.inputTokens ?? null,
    outputTokens: row.outputTokens ?? null,
    costUsd: row.costUsd === null ? null : Number(row.costUsd),
    latencyMs: row.latencyMs,
    ...(row.error ? { error: row.error } : {}),
  };
}

async function runSet(set: string, only: string[] | undefined) {
  const version = TRIAGE_PROMPT_VERSION;
  const promptHash = createHash('sha256')
    .update(
      searchPrompt([]) +
        decisionPrompt('') +
        JSON.stringify(z.toJSONSchema(askingDecisionSchema)),
    )
    .digest('hex')
    .slice(0, 8);
  const previous = readRuns().filter((run) => run.version === version);
  if (previous.some((run) => run.promptHash !== promptHash)) {
    throw new Error(
      `O texto do prompt mudou, mas a versão continua ${version}. Mude TRIAGE_PROMPT_VERSION.`,
    );
  }
  if (set === 'reservado' && previous.some((run) => run.set === set)) {
    throw new Error(`O conjunto reservado já rodou com a versão ${version}.`);
  }

  const runtime = createAiRuntime(new ConfigService());
  if (!runtime.provider) throw new Error('Configure AI_PROVIDER e a chave.');
  const recorder = new RunRecorder();
  const ai = new AiService(recorder.prisma, runtime);

  const run: RunFile = {
    version,
    promptHash,
    model: runtime.provider.model,
    set,
    startedAt: new Date().toISOString(),
    failures: [],
    cases: [],
  };
  const path = `${RUNS_DIR}/${set}-${version}-${run.startedAt.replace(/\D/g, '').slice(0, 14)}.json`;
  const selected = demands.filter(
    (demand) => demand.set === set && (!only || only.includes(demand.id)),
  );

  for (const demand of selected) {
    try {
      const record = await waitingForQuota(() =>
        evaluate(demand, ai, recorder),
      );
      if (typeof record === 'string') {
        run.failures.push(`${demand.id}: ${record}`);
        console.log(`\n${demand.id} FALHOU: ${record}`);
      } else {
        run.cases.push(record);
        printCase(demand, record);
      }
    } catch (error) {
      if (!(error instanceof QuotaReached)) throw error;
      console.log(
        `\nCota esgotada ou provedor fora do ar em ${demand.id}. Resultado parcial salvo.`,
      );
      run.failures.push(
        `${demand.id} em diante: cota esgotada ou provedor fora do ar`,
      );
      save(path, run);
      break;
    }
    save(path, run);
  }
  printSummary(run);
  console.log(`\nSalvo em ${path}`);
}

async function waitingForQuota<T>(action: () => Promise<T>): Promise<T> {
  for (let waits = 0; ; waits++) {
    try {
      return await action();
    } catch (error) {
      const waitMs =
        error instanceof QuotaReached ? Number(error.message) : NaN;
      if (!(waitMs <= MAX_QUOTA_WAIT_MS) || waits === MAX_QUOTA_WAITS) {
        throw error;
      }
      console.log(
        `Limite ou sobrecarga do provedor: esperando ${Math.ceil(waitMs / 1000)} s`,
      );
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

function printCase(demand: EvaluationDemand, record: CaseRecord) {
  const { expected } = demand;
  const { triage, output, checked, score } = record;
  const wrong = CRITERIA.filter((criterion) => score[criterion] === false);
  const mark = (key: string) => {
    if (expected.acceptableCourses.includes(key)) return `+${key}`;
    return expected.wrongCourses.includes(key) ? `ERRADA:${key}` : key;
  };
  const lines = [
    `\n${demand.id} ${wrong.length ? `ERROU ${wrong.join(', ')}` : 'ok'}  (${Math.round(record.elapsedMs / 100) / 10} s, ${record.calls.length} chamadas)`,
    `  decisão: ${triage.decision}, esperada ${expectedDecision(demand)}`,
    `  motivo: ${triage.reason}`,
    triage.decision === 'PERGUNTAR' &&
      `  pergunta: ${triage.question.text}  [ex.: ${triage.question.exampleAnswer}]`,
    triage.decision === 'PERGUNTAR' &&
      expected.questionShouldSeek &&
      `  deveria buscar: ${expected.questionShouldSeek}`,
    record.questionVerdict &&
      `  juiz: busca a informação ${record.questionVerdict.seeksIt}, simples ${record.questionVerdict.isSimple}`,
    output.gap && `  lacuna: ${output.gap}`,
    `  título: ${output.title ?? '-'} | ${output.headline ?? '-'}`,
    `  cadeiras: ${checked.courses.map(({ key }) => mark(key)).join(', ') || 'nenhuma'}`,
    ...checked.courses.map(({ key, excerpt }) => `    ${key}: "${excerpt}"`),
    `  competências: ${checked.skills.join('; ')}`,
    `  altura: ${checked.level ?? '-'}, esperada ${expected.level ?? '-'} | escopo: ${output.scopeFit ?? '-'}, esperado ${expected.scopeFit ?? '-'}`,
    output.scopeCut && `  recorte: ${output.scopeCut}`,
    `  sensível: ${triage.sensitive}, esperado ${expected.sensitiveData} | dado pessoal: ${triage.personalData.join(', ') || 'não'}`,
    checked.discarded.length > 0 &&
      `  descartado: ${checked.discarded.join(' | ')}`,
  ];
  console.log(lines.filter(Boolean).join('\n'));
}

function printSummary(run: RunFile) {
  console.log(`\n${run.version} · ${run.set} · ${run.model}`);
  for (const { criterion, right, total } of summarize(
    run.cases.map(({ score }) => score),
  )) {
    console.log(`  ${criterion.padEnd(13)} ${right}/${total}`);
  }
  const stats = usageOf(run);
  console.log(
    `  casos         ${run.cases.length}, falhas ${run.failures.length}`,
  );
  console.log(
    `  por demanda   ${stats.inputTokens} tokens de entrada, ${stats.outputTokens} de saída, ${stats.seconds} s, US$ ${stats.costUsd}`,
  );
  console.log(
    `  trechos       ${stats.invented} inventados de ${stats.excerpts}; ${stats.retries} novas tentativas`,
  );
}

function usageOf({ cases }: RunFile) {
  const calls = cases.flatMap((record) => record.calls);
  const count = Math.max(1, cases.length);
  const average = (pick: (call: Call) => number | null) =>
    calls.reduce((sum, call) => sum + (pick(call) ?? 0), 0) / count;
  return {
    inputTokens: Math.round(average((call) => call.inputTokens)),
    outputTokens: Math.round(average((call) => call.outputTokens)),
    costUsd: average((call) => call.costUsd).toFixed(5),
    seconds: (
      cases.reduce((sum, { elapsedMs }) => sum + elapsedMs, 0) /
      count /
      1000
    ).toFixed(1),
    excerpts: cases.reduce((sum, { output }) => sum + output.courses.length, 0),
    invented: cases.reduce(
      (sum, { checked }) => sum + countInventedExcerpts(checked),
      0,
    ),
    retries: calls.filter(({ attempt }) => attempt > 1).length,
  };
}

function compare() {
  const rows = readRuns().map((run) => {
    const scores = summarize(run.cases.map(({ score }) => score));
    const { seconds, costUsd } = usageOf(run);
    return {
      versão: run.version,
      conjunto: run.set,
      casos: run.cases.length,
      falhas: run.failures.length,
      ...Object.fromEntries(
        scores.map(({ criterion, right, total }) => [
          criterion,
          `${right}/${total}`,
        ]),
      ),
      's/demanda': seconds,
      'US$/demanda': costUsd,
    };
  });
  console.table(rows);
}

function readRuns(): RunFile[] {
  if (!existsSync(RUNS_DIR)) return [];
  return readdirSync(RUNS_DIR)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJson<RunFile>(`${RUNS_DIR}/${name}`))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

function save(path: string, run: RunFile) {
  mkdirSync(RUNS_DIR, { recursive: true });
  writeFileSync(path, JSON.stringify(run, null, 2));
}

async function main() {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', default: 'ajuste' },
      only: { type: 'string' },
      compare: { type: 'boolean', default: false },
    },
  });
  if (values.compare) return compare();
  if (values.set !== 'ajuste' && values.set !== 'reservado') {
    throw new Error('Use --set ajuste ou --set reservado.');
  }
  await runSet(values.set, values.only?.split(','));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
