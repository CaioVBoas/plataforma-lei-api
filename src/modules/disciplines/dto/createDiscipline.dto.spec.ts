import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateDisciplineDto } from './createDiscipline.dto';
import { UpdateDisciplineDto } from './updateDiscipline.dto';

const dates = {
  linkDeadline: '2027-04-09',
  midtermAt: '2027-05-07',
  finalAt: '2027-06-25',
  endsAt: '2027-07-02',
};
const valid = { courseKey: 'banco-de-dados', students: 30, dates };

const check = (body: Record<string, unknown>) =>
  validate(plainToInstance(CreateDisciplineDto, body));

describe('CreateDisciplineDto', () => {
  it('aceita corpo válido', async () => {
    expect(await check(valid)).toHaveLength(0);
  });

  it.each<[string, unknown]>([
    ['courseKey', ''],
    ['courseKey', undefined],
    ['students', 0],
    ['dates', undefined],
    ['dates', []],
    ['dates', { ...dates, endsAt: undefined }],
    ['dates', { ...dates, finalAt: '2027-02-30' }],
    ['dates', { ...dates, midtermAt: '07/05/2027' }],
  ])('recusa %s = %j', async (field, value) => {
    expect(await check({ ...valid, [field]: value })).not.toHaveLength(0);
  });
});

describe('UpdateDisciplineDto', () => {
  const checkUpdate = (body: Record<string, unknown>) =>
    validate(plainToInstance(UpdateDisciplineDto, body));

  it('aceita corpo vazio, competências vazias e textos aparados', async () => {
    expect(await checkUpdate({})).toHaveLength(0);
    expect(await checkUpdate({ skills: [] })).toHaveLength(0);
    const dto = plainToInstance(UpdateDisciplineDto, { name: ' Extensão ' });
    expect(dto.name).toBe('Extensão');
  });

  it.each<[string, unknown]>([
    ['name', '   '],
    ['level', 'basic'],
    ['students', 0],
    ['students', null],
    ['teamSize', 0],
    ['skills', ['  ']],
    ['dates', null],
    ['dates', { linkDeadline: '2027-04-09' }],
  ])('recusa %s = %j', async (field, value) => {
    expect(await checkUpdate({ [field]: value })).not.toHaveLength(0);
  });
});
