import { NivelCurso } from '@prisma/client';
import { CatalogProgram } from '../courseCatalog/courseCatalog.import';
import {
  CourseDays,
  courseDatesProblem,
  levelOfCatalogCourse,
} from './disciplines.rules';

describe('levelOfCatalogCourse', () => {
  it.each<[(number | null)[], NivelCurso]>([
    [[1], NivelCurso.INICIANTE],
    [[5, 3], NivelCurso.INICIANTE],
    [[4], NivelCurso.INTERMEDIARIO],
    [[6, null], NivelCurso.INTERMEDIARIO],
    [[7], NivelCurso.AVANCADO],
    [[null], NivelCurso.INTERMEDIARIO],
    [[], NivelCurso.INTERMEDIARIO],
  ])('vale o menor período de %j', (periods, level) => {
    const programs = periods.map((period) => ({ period }) as CatalogProgram);
    expect(levelOfCatalogCourse(programs)).toBe(level);
  });
});

describe('courseDatesProblem', () => {
  const dates: CourseDays = {
    linkDeadline: '2027-04-09',
    midtermAt: '2027-05-07',
    finalAt: '2027-06-25',
    endsAt: '2027-07-02',
  };
  const problem = (change: Partial<CourseDays>, today = '2026-12-30') =>
    courseDatesProblem({ ...dates, ...change }, '2027-03-01', today);

  it('aceita datas em ordem, mesmo iguais, até um ano depois do início', () => {
    expect(problem({})).toBeNull();
    expect(
      problem({
        linkDeadline: '2027-03-01',
        midtermAt: '2027-03-01',
        finalAt: '2027-03-01',
        endsAt: '2027-03-01',
      }),
    ).toBeNull();
    expect(problem({ endsAt: '2028-03-01' })).toBeNull();
  });

  it.each<[Partial<CourseDays>, string]>([
    [
      { linkDeadline: '2027-02-28' },
      'O prazo do SIGAA não pode vir antes do início do semestre (01/03/2027).',
    ],
    [
      { midtermAt: '2027-04-08' },
      'A entrega parcial não pode vir antes do prazo do SIGAA.',
    ],
    [
      { finalAt: '2027-05-06' },
      'A entrega final não pode vir antes da parcial.',
    ],
    [
      { endsAt: '2027-06-24' },
      'O fim do semestre não pode vir antes da entrega final.',
    ],
    [
      { endsAt: '2028-03-02' },
      'O fim do semestre não pode passar de um ano depois do início do semestre.',
    ],
  ])('recusa %j', (change, message) => {
    expect(problem(change)).toBe(message);
  });

  it('aceita o prazo no próprio dia e recusa o que já passou', () => {
    expect(problem({}, '2027-04-09')).toBeNull();
    expect(problem({}, '2027-04-10')).toBe(
      'O prazo do SIGAA não pode ser antes de hoje.',
    );
    expect(courseDatesProblem(dates, '2027-03-01', null)).toBeNull();
  });
});
