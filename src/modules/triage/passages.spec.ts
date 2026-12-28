import { readFileSync } from 'node:fs';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { normalizeText } from './literalText';
import { courseTexts, numberPassages, splitPassages } from './passages';

const catalog = JSON.parse(
  readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
) as CatalogCourse[];

describe('splitPassages', () => {
  it('separa por linha, frase e ponto e vírgula, sem marcador de lista', () => {
    expect(
      splitPassages('1. Redes sem fio\n- Protocolos; Camadas.\n\n2.\n5G'),
    ).toEqual(['Redes sem fio', 'Protocolos;', 'Camadas.']);
  });

  it('quebra nas vírgulas o que é longo', () => {
    const passages = splitPassages(
      Array(40).fill('modelagem de dados').join(', '),
    );

    expect(passages.length).toBeGreaterThan(1);
    expect(Math.max(...passages.map(({ length }) => length))).toBeLessThan(202);
  });
});

describe('numberPassages', () => {
  it('numera sem repetir e só com texto que está na cadeira', () => {
    const { passages } = numberPassages(catalog);
    const byKey = new Map(catalog.map((course) => [course.key, course]));

    const invented = [...passages.values()].filter(
      ({ courseKey, text }) =>
        !courseTexts(byKey.get(courseKey)!).some((source) =>
          normalizeText(source.text).includes(normalizeText(text)),
        ),
    );

    expect(passages.size).toBeGreaterThan(catalog.length);
    expect(invented).toEqual([]);
  });

  it('separa por curso o conteúdo que diverge', () => {
    const { prompt } = numberPassages(
      catalog.filter(({ key }) => key === 'banco-de-dados'),
    );

    expect(prompt).toContain('Conteúdo (CC, SI, IA):');
    expect(prompt).toContain('Conteúdo (EC):');
  });
});
