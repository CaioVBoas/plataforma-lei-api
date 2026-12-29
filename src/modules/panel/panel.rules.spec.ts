import {
  calendarProblem,
  changedFields,
  PanelDate,
  PanelValues,
} from './panel.rules';

const current: PanelValues = {
  scope: 'Um protótipo',
  deliverables: '',
  kickoff: '2026-08-31',
  midterm: '2026-10-09',
  final: '2026-11-27',
};

describe('changedFields', () => {
  it('ignora o que não veio e o que ficou igual, a menos de espaços', () => {
    expect(
      changedFields(current, { scope: ' Um protótipo\n', midterm: undefined }),
    ).toEqual([]);
  });

  it('não conta espaço que já estava no texto gravado', () => {
    const withSpace = { ...current, scope: 'Um protótipo ' };
    expect(changedFields(withSpace, { scope: 'Um protótipo ' })).toEqual([]);
  });

  it('diz o antes e o depois de cada campo, e aceita apagar o texto', () => {
    expect(changedFields(current, { scope: '', final: '2026-12-01' })).toEqual([
      { field: 'scope', before: 'Um protótipo', after: '' },
      { field: 'final', before: '2026-11-27', after: '2026-12-01' },
    ]);
  });
});

describe('calendarProblem', () => {
  const semester = { start: '2026-08-03', end: '2026-12-04' };
  const problem = (dates: Partial<Record<PanelDate, string>>) =>
    calendarProblem(
      { ...current, ...dates },
      semester,
      Object.keys(dates) as PanelDate[],
    );

  it('aceita os dois limites do semestre', () => {
    expect(
      problem({ kickoff: semester.start, final: semester.end }),
    ).toBeNull();
  });

  it.each([{ kickoff: '2026-08-02' }, { final: '2026-12-05' }])(
    'recusa fora do semestre: %o',
    (dates) => {
      expect(problem(dates)).toContain('semestre');
    },
  );

  it('aceita o mesmo dia, mas não a ordem trocada', () => {
    expect(problem({ midterm: current.kickoff })).toBeNull();
    expect(problem({ final: current.midterm })).toBeNull();
    expect(problem({ midterm: '2026-08-30' })).toContain('início');
    expect(problem({ kickoff: '2026-10-10' })).toContain('início');
    expect(problem({ final: '2026-10-08' })).toContain('final');
    expect(problem({ midterm: '2026-11-28' })).toContain('final');
  });

  it('não cobra data antiga que ninguém mudou', () => {
    const legacy = { ...current, kickoff: '2026-07-01', midterm: '2026-06-01' };
    expect(calendarProblem(legacy, semester, ['final'])).toBeNull();
  });
});
