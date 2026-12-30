import { readFileSync } from 'fs';
import {
  CATALOG_PATH,
  CatalogName,
  DEMANDS_PATH,
  EvaluationDemand,
  REVIEW_PATH,
  readJson,
  renderReview,
} from '../../../test/ai/renderReview';

const demands = readJson<EvaluationDemand[]>(DEMANDS_PATH);
const catalog = readJson<CatalogName[]>(CATALOG_PATH);

describe('demandas de avaliação da IA', () => {
  it('são 24, com código único e um terço reservado', () => {
    expect(new Set(demands.map((d) => d.id)).size).toBe(24);
    expect(demands).toHaveLength(24);
    expect(demands.filter((d) => d.set === 'reservado')).toHaveLength(8);
  });

  it.each(demands)('$id está preenchida', ({ answers, expected }) => {
    for (const answer of Object.values(answers)) {
      expect(answer.trim()).not.toBe('');
    }
    expect(expected.status).toBe('proposto, falta conferência humana');
    expect(expected.rationale).not.toBe('');
    expect(Boolean(expected.questionShouldSeek)).toBe(
      expected.outcome === 'perguntar',
    );
  });

  it.each(demands)('$id só cita cadeiras do catálogo', ({ expected }) => {
    const keys = new Set(catalog.map((c) => c.key));
    const { acceptableCourses, wrongCourses } = expected;
    const cited = [...acceptableCourses, ...wrongCourses];
    expect(cited.filter((key) => !keys.has(key))).toEqual([]);
    expect(new Set(cited).size).toBe(cited.length);
  });

  it.each(demands)('$id tem gabarito coerente', ({ expected }) => {
    if (expected.outcome === 'publicar') {
      expect(expected.acceptableCourses.length).toBeGreaterThan(0);
      expect(expected.level).not.toBeNull();
      expect(expected.scopeFit).toBe('CABE_NO_SEMESTRE');
    }
    if (expected.outcome === 'barrar') {
      expect(expected.acceptableCourses).toEqual([]);
      expect(expected.level).toBeNull();
      expect(expected.scopeFit).toBeNull();
    }
  });

  it('tem o documento de conferência em dia com os dados', () => {
    expect(readFileSync(REVIEW_PATH, 'utf8')).toBe(
      renderReview(demands, catalog),
    );
  });
});
