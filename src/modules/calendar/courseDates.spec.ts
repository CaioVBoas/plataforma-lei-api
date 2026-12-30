import { effectiveDates, requireCourseDates } from './courseDates';

const none = {
  linkDeadline: null,
  midtermAt: null,
  finalAt: null,
  endsAt: null,
};
const all = (value: string) => ({
  linkDeadline: new Date(value),
  midtermAt: new Date(value),
  finalAt: new Date(value),
  endsAt: new Date(value),
});

describe('datas da turma', () => {
  it('vale a data da turma e, sem ela, a do calendário', () => {
    expect(effectiveDates(all('2027-06-01'), all('2027-07-01'))).toEqual(
      all('2027-06-01'),
    );
    expect(effectiveDates(none, all('2027-07-01'))).toEqual(all('2027-07-01'));
    expect(effectiveDates(all('2027-06-01'), none)).toEqual(all('2027-06-01'));
  });

  it('falta alguma: nada vale', () => {
    expect(effectiveDates(none, none)).toBeNull();
    expect(effectiveDates(none, null)).toBeNull();
    expect(() => requireCourseDates(none, none)).toThrow(
      'As datas desta turma ainda não foram preenchidas.',
    );
  });
});
