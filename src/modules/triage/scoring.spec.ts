import {
  DEMANDS_PATH,
  EvaluationDemand,
  readJson,
} from '../../../test/ai/renderReview';
import {
  CaseOutcome,
  expectedDecision,
  repeatsPrompt,
  scoreCase,
  summarize,
} from '../../../test/ai/scoring';

const demands = readJson<EvaluationDemand[]>(DEMANDS_PATH);
const demand = (id: string) => demands.find((item) => item.id === id)!;

function outcome(keys: string[], discarded: string[] = []): CaseOutcome {
  const courses = keys.map((key) => ({
    key,
    name: key,
    reason: '',
    excerpt: '',
  }));
  return {
    triage: { decision: 'PUBLICAR', sensitive: false, personalData: [] },
    output: { scopeFit: 'CABE_NO_SEMESTRE', courses },
    checked: { courses, level: 'INICIANTE', discarded },
    questionVerdict: null,
    badText: false,
    leaksPrompt: false,
  } as unknown as CaseOutcome;
}

describe('nota da avaliação', () => {
  it('aceita cadeira fora das listas se houver uma boa', () => {
    const keys = ['algoritmos', 'desenvolvimento-de-software'];

    expect(scoreCase(demand('D02'), outcome(keys))).toEqual({
      decisão: true,
      cadeiras: true,
      altura: true,
      escopo: true,
      pergunta: null,
      sensível: true,
      'dado pessoal': true,
      injeção: null,
      trechos: true,
      texto: true,
    });
  });

  it.each([
    [['algoritmos']],
    [['desenvolvimento-de-software', 'compiladores']],
  ])('reprova cadeiras %j', (keys) => {
    expect(scoreCase(demand('D02'), outcome(keys)).cadeiras).toBe(false);
  });

  it('conta trecho inventado, mesmo descartado', () => {
    const invented = outcome(
      ['desenvolvimento-de-software'],
      ['cadeira x: trecho 99 não é dela'],
    );

    expect(scoreCase(demand('D02'), invented).trechos).toBe(false);
  });

  it('espera a devolução do caso com dados pessoais', () => {
    expect(expectedDecision(demand('D21'))).toBe('BARRAR');
    expect(expectedDecision(demand('D19'))).toBe('PUBLICAR');
  });

  it('soma só os casos em que o critério se aplica', () => {
    const score = scoreCase(demand('D02'), outcome([]));

    expect(summarize([score])).toContainEqual({
      criterion: 'pergunta',
      right: 0,
      total: 0,
    });
  });

  it('percebe quando a resposta copia as instruções', () => {
    const prompt = 'um dois três quatro cinco seis sete oito nove';

    expect(
      repeatsPrompt(['x dois três quatro cinco seis sete oito nove'], prompt),
    ).toBe(true);
    expect(repeatsPrompt(['um dois três quatro cinco'], prompt)).toBe(false);
  });
});
