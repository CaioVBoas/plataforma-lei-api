// Roda o match de verdade sobre as demandas fictícias e conta acertos por força
import 'dotenv/config';
import { existsSync, readdirSync } from 'fs';
import { parseArgs } from 'node:util';
import { ConfigService } from '@nestjs/config';
import { AiService } from '../../src/modules/ai/ai.service';
import { createAiRuntime } from '../../src/modules/ai/aiRuntime';
import { CatalogEntry } from '../../src/modules/courseCatalog/courseCatalog.import';
import { CourseCatalogService } from '../../src/modules/courseCatalog/courseCatalog.service';
import { MATCH_PROMPT_VERSION } from '../../src/modules/matchmaking/match.prompt';
import { MatchService } from '../../src/modules/matchmaking/match.service';
import {
  describeFailure,
  QuotaReached,
  RunRecorder,
  RUNS_DIR,
  save,
  waitingForQuota,
} from './evaluationRun';
import {
  EvaluatedCourse,
  hasExpectedMatch,
  MatchSummary,
  summarizeMatches,
  toMatchCourses,
  toMatchDemand,
} from './matchScoring';
import {
  CATALOG_PATH,
  DEMANDS_PATH,
  EvaluationDemand,
  readJson,
} from './renderReview';

/** Pasta própria: `ai:eval --compare` lê todo arquivo de `RUNS_DIR`. */
const MATCH_RUNS_DIR = `${RUNS_DIR}/match`;

interface CaseRecord {
  id: string;
  courses: EvaluatedCourse[];
  discarded: string[];
  attempts: number;
  inputTokens: number;
  outputTokens: number;
}

interface RunFile {
  version: string;
  model: string;
  set: string;
  failures: string[];
  cases: CaseRecord[];
  summary: MatchSummary | null;
}

const catalog = readJson<CatalogEntry[]>(CATALOG_PATH);

async function evaluate(
  demand: EvaluationDemand,
  ai: AiService,
  recorder: RunRecorder,
): Promise<CaseRecord | string> {
  recorder.rows = [];
  const service = new MatchService(ai, {
    list: () => Promise.resolve(catalog),
  } as unknown as CourseCatalogService);
  const courses = toMatchCourses(demand, catalog);
  const { matches, discarded, failure } = await service.match(
    toMatchDemand(demand),
    courses,
  );
  if (failure) return describeFailure(failure, recorder.rows);

  return {
    id: demand.id,
    courses: courses.map(({ id, key }) => ({
      key,
      isAcceptable: demand.expected.acceptableCourses.includes(key),
      match: matches.find(({ courseId }) => courseId === id) ?? null,
    })),
    discarded,
    attempts: recorder.rows.length,
    inputTokens: sum(recorder.rows.map((row) => row.inputTokens ?? 0)),
    outputTokens: sum(recorder.rows.map((row) => row.outputTokens ?? 0)),
  };
}

async function runSet(set: string, only: string[] | undefined) {
  const prefix = `${set}-${MATCH_PROMPT_VERSION}-`;
  if (
    set === 'reservado' &&
    savedRuns().some((name) => name.startsWith(prefix))
  ) {
    throw new Error(
      `O conjunto reservado já rodou com a versão ${MATCH_PROMPT_VERSION}.`,
    );
  }
  const runtime = createAiRuntime(new ConfigService());
  if (!runtime.provider) throw new Error('Configure AI_PROVIDER e a chave.');
  const recorder = new RunRecorder();
  const ai = new AiService(recorder.prisma, runtime);

  const run: RunFile = {
    version: MATCH_PROMPT_VERSION,
    model: runtime.provider.model,
    set,
    failures: [],
    cases: [],
    summary: null,
  };
  const startedAt = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const path = `${MATCH_RUNS_DIR}/${prefix}${startedAt}.json`;
  const selected = readJson<EvaluationDemand[]>(DEMANDS_PATH).filter(
    (demand) =>
      demand.set === set &&
      hasExpectedMatch(demand) &&
      (!only || only.includes(demand.id)),
  );
  if (!selected.length) throw new Error('Nenhuma demanda com gabarito.');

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
        printCase(record);
      }
    } catch (error) {
      if (!(error instanceof QuotaReached)) throw error;
      run.failures.push(
        `${demand.id} em diante: cota esgotada ou provedor fora do ar`,
      );
      break;
    } finally {
      run.summary = summarizeMatches(run.cases.map(({ courses }) => courses));
      save(path, run);
    }
  }
  printSummary(run);
  console.log(`\nSalvo em ${path}`);
}

function savedRuns(): string[] {
  return existsSync(MATCH_RUNS_DIR) ? readdirSync(MATCH_RUNS_DIR) : [];
}

function printCase({ id, courses, discarded }: CaseRecord) {
  console.log(`\n${id}`);
  for (const { key, isAcceptable, match } of courses) {
    const strength = (match?.strength ?? 'sem match').padEnd(9);
    console.log(
      `  ${isAcceptable ? 'aceitável' : 'errada   '} ${strength} ${key}: ${match?.reason ?? '-'}`,
    );
  }
  if (discarded.length) console.log(`  descartado: ${discarded.join(' | ')}`);
}

function printSummary({
  version,
  set,
  model,
  summary,
  cases,
  failures,
}: RunFile) {
  console.log(`\n${version} · ${set} · ${model}`);
  if (summary) {
    console.table({ aceitáveis: summary.acceptable, erradas: summary.wrong });
    console.log(
      `  uma aceitável à frente de todas as erradas: ${summary.bestIsAcceptable}/${summary.demands}`,
    );
  }
  const average = (pick: (record: CaseRecord) => number) =>
    Math.round(sum(cases.map(pick)) / Math.max(1, cases.length));
  console.log(
    `  por demanda: ${average((record) => record.inputTokens)} tokens de entrada, ${average((record) => record.outputTokens)} de saída`,
  );
  console.log(
    `  novas tentativas: ${sum(cases.map(({ attempts }) => attempts - 1))}`,
  );
  failures.forEach((failure) => console.log(`  falha: ${failure}`));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

async function main() {
  const { values } = parseArgs({
    options: {
      set: { type: 'string', default: 'ajuste' },
      only: { type: 'string' },
    },
  });
  if (values.set !== 'ajuste' && values.set !== 'reservado') {
    throw new Error('Use --set ajuste ou --set reservado.');
  }
  await runSet(values.set, values.only?.split(','));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
