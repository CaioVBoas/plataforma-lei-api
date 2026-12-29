import { readFileSync } from 'node:fs';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { findSyllabus } from './courseSyllabus';

const catalog = JSON.parse(
  readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
) as CatalogCourse[];

describe('findSyllabus', () => {
  it('acha a cadeira pelo nome, sem diferença de acento nem caixa', () => {
    const syllabus = findSyllabus(catalog, 'VISUALIZACAO  de dados');

    expect(syllabus.length).toBeGreaterThan(0);
    expect(syllabus).toEqual(findSyllabus(catalog, 'Visualização de Dados'));
  });

  it.each(['Projeto de Extensão em Software', 'Banco', 'Redes', ''])(
    'não aproxima nome sem correspondência exata: "%s"',
    (name) => expect(findSyllabus(catalog, name)).toEqual([]),
  );

  it('com ementa diferente por curso, usa só o que está em todos', () => {
    const syllabus = findSyllabus(
      [
        course('a', ['CC'], 'Modelagem relacional. Álgebra relacional.'),
        course('b', ['SI'], 'Projeto físico. Modelagem  Relacional.'),
      ],
      'Banco de Dados',
    );

    expect(syllabus).toEqual(['Modelagem relacional.']);
  });

  it('fica sem ementa quando os cursos não têm nada em comum', () => {
    expect(findSyllabus(catalog, 'Redes de Computadores')).toEqual([]);
  });

  function course(
    key: string,
    programs: ('CC' | 'SI')[],
    syllabus: string,
  ): CatalogCourse {
    return {
      key,
      name: 'Banco de Dados',
      workloadHours: 60,
      syllabus,
      syllabusVariants: null,
      content: null,
      contentVariants: null,
      programs: programs.map((program) => ({
        program,
        period: null,
        kind: null,
        theoryHours: null,
        practiceHours: null,
        prerequisites: null,
        corequisites: null,
        page: 1,
      })),
    };
  }
});
