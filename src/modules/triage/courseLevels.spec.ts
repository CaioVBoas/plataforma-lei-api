import { readFileSync } from 'node:fs';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { earliestPeriods, levelOfDemand } from './courseLevels';

const catalog = JSON.parse(
  readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
) as CatalogCourse[];

describe('earliestPeriods', () => {
  const periods = earliestPeriods(catalog);

  it('usa o período mais cedo entre os cursos', () => {
    // CC, SI e IA no 3º; EC no 5º
    expect(periods.get('banco-de-dados')).toBe(3);
  });

  it('põe a eletiva depois do pré-requisito', () => {
    // Pede Desenvolvimento de Software, do 2º
    expect(periods.get('programacao-com-novas-tecnologias')).toBe(3);
  });

  it('não inventa período para eletiva sem pré-requisito', () => {
    expect(periods.has('introducao-a-libras')).toBe(false);
  });

  it('não trava quando um pré-requisito aponta para ele mesmo', () => {
    const course = {
      ...catalog[0],
      key: 'a',
      name: 'Cadeira A',
      programs: [
        { ...catalog[0].programs[0], period: null, prerequisites: 'Cadeira A' },
      ],
    };

    expect(earliestPeriods([course]).size).toBe(0);
  });
});

describe('levelOfDemand', () => {
  it.each([
    [[2, 3], 'INICIANTE'],
    [[7, 2], 'INICIANTE'],
    [[1], 'INICIANTE'],
    [[3, 4], 'INTERMEDIARIO'],
    [[3, 7], 'INTERMEDIARIO'],
    [[6, 7], 'AVANCADO'],
    [[], 'INTERMEDIARIO'],
  ])('com cadeiras dos períodos %j, é %s', (periods, level) => {
    expect(levelOfDemand(periods)).toBe(level);
  });

  it('põe no início do curso o projeto comum de software', () => {
    const periods = earliestPeriods(catalog);
    const courses = ['desenvolvimento-de-software', 'banco-de-dados'];

    expect(levelOfDemand(courses.map((key) => periods.get(key)!))).toBe(
      'INICIANTE',
    );
  });
});
