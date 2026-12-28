import { readFileSync } from 'node:fs';
import { CatalogCourse } from '../courseCatalog/courseCatalog.import';
import { earliestPeriods, levelOfPeriod } from './courseLevels';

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

describe('levelOfPeriod', () => {
  it.each([
    [1, 'INICIANTE'],
    [2, 'INICIANTE'],
    [3, 'INTERMEDIARIO'],
    [5, 'INTERMEDIARIO'],
    [6, 'AVANCADO'],
  ])('põe o período %i em %s', (period, level) => {
    expect(levelOfPeriod(period)).toBe(level);
  });
});
