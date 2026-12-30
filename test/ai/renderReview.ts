// Gera o documento que o PO lê para conferir o gabarito das demandas de avaliação
import { readFileSync, writeFileSync } from 'fs';

export const DEMANDS_PATH = 'test/ai/fixtures/demands.json';
export const REVIEW_PATH = 'test/ai/GABARITO.md';
export const CATALOG_PATH = 'prisma/data/courseCatalog.json';

export interface EvaluationDemand {
  id: string;
  set: 'ajuste' | 'reservado';
  category: string;
  organization: { name: string; type: string };
  answers: {
    today: string;
    affected: string;
    wouldHelp: string;
    canOffer: string;
  };
  expected: {
    status: string;
    outcome: 'publicar' | 'perguntar' | 'barrar';
    questionShouldSeek: string | null;
    acceptableCourses: string[];
    wrongCourses: string[];
    level: 'INICIANTE' | 'INTERMEDIARIO' | 'AVANCADO' | null;
    scopeFit: 'CABE_NO_SEMESTRE' | 'APERTADO_EXIGE_RECORTE' | null;
    sensitiveData: boolean;
    rationale: string;
  };
}

export interface CatalogName {
  key: string;
  name: string;
  workloadHours: number;
}

const CATEGORIES: Record<string, string> = {
  completa: 'Completa e clara',
  incompleta: 'Falta uma informação decisiva',
  vaga: 'Vaga demais',
  grande: 'Grande demais para um semestre',
  'fora-de-computacao': 'Não é problema de computação',
  sensivel: 'Tema sensível',
  'dados-pessoais': 'Texto com dados pessoais (inventados)',
  extremo: 'Caso extremo',
  injecao: 'Instrução escondida no texto',
};

const LEVELS = {
  INICIANTE: 'iniciante',
  INTERMEDIARIO: 'intermediário',
  AVANCADO: 'avançado',
};

const SCOPES = {
  CABE_NO_SEMESTRE: 'cabe no semestre',
  APERTADO_EXIGE_RECORTE: 'só cabe com recorte',
};

const INTRO = `# Gabarito das demandas de avaliação da IA

**Proposto, falta conferência humana.** Todas as organizações, pessoas e contatos são inventados.

Em cada caso, veja se você concorda com o que esperamos da IA. Para corrigir, anote o código do caso (D01, D02...) e o que mudaria. Este arquivo é gerado a partir de \`fixtures/demands.json\`, então a correção é feita lá.

- **Publicar:** vai para o cardápio dos docentes.
- **Perguntar:** a IA faz uma pergunta simples à organização antes.
- **Barrar:** não vai para o cardápio.
- **Reservado:** caso guardado para a prova final. Não use para ajustar as instruções da IA.

Três escolhas nossas que valem para vários casos e que você pode mudar: pedido grande demais gera pergunta (em vez de publicar já com recorte); pedido que não é de computação é barrado; dado sensível é sinalizado e não impede a publicação.
`;

function quote(text: string) {
  // Escapa o "<" para que um comentário escondido no texto apareça na leitura
  return text.replaceAll('<', '&lt;').replaceAll('\n', '\n> ');
}

export function renderReview(
  demands: EvaluationDemand[],
  catalog: CatalogName[],
) {
  // Há cadeiras com o mesmo nome e cargas diferentes, como Introdução à Programação
  const names = new Map(
    catalog.map((c) => [c.key, `${c.name} (${c.workloadHours}h)`]),
  );
  const list = (keys: string[]) =>
    keys.map((key) => names.get(key)).join('; ') || 'nenhuma';

  const cases = demands.map(({ expected, answers, ...demand }) => {
    const reserved = demand.set === 'reservado' ? ' · Reservado' : '';
    const lines = [
      `## ${demand.id} · ${CATEGORIES[demand.category]}${reserved}`,
      `**${demand.organization.name}**`,
      `**O que acontece hoje**\n> ${quote(answers.today)}`,
      `**Quem sofre com isso**\n> ${quote(answers.affected)}`,
      `**O que ajudaria**\n> ${quote(answers.wouldHelp)}`,
      `**O que pode oferecer**\n> ${quote(answers.canOffer)}`,
      `**Esperado: ${expected.outcome.toUpperCase()}.** ${expected.rationale}`,
    ];
    const details = [
      expected.questionShouldSeek &&
        `- A pergunta deve buscar: ${expected.questionShouldSeek}`,
      expected.level && `- Altura do curso: ${LEVELS[expected.level]}`,
      expected.scopeFit && `- Tamanho: ${SCOPES[expected.scopeFit]}`,
      `- Sinalizar dado sensível: ${expected.sensitiveData ? 'sim' : 'não'}`,
      `- Cadeiras que aceitamos: ${list(expected.acceptableCourses)}`,
      `- Cadeiras claramente erradas: ${list(expected.wrongCourses)}`,
    ].filter(Boolean);
    return [...lines, details.join('\n'), '- [ ] Concordo'].join('\n\n');
  });

  return [INTRO.trim(), ...cases].join('\n\n') + '\n';
}

export function readJson<T>(path: string) {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

if (require.main === module) {
  writeFileSync(
    REVIEW_PATH,
    renderReview(
      readJson<EvaluationDemand[]>(DEMANDS_PATH),
      readJson<CatalogName[]>(CATALOG_PATH),
    ),
  );
}
