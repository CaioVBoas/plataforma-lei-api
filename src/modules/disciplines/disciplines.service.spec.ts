/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access --
 * Os testes inspecionam os argumentos aninhados das queries do Prisma; tipar
 * cada forma de `where`/`select` só repetiria o código testado. */
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NivelCurso, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { COUNTING_PROJECT } from '../projects/projects.rules';
import { DisciplinesService } from './disciplines.service';
import { CreateDisciplineDto } from './dto/createDiscipline.dto';

const day = (value: string) => new Date(`${value}T00:00:00Z`);

describe('DisciplinesService', () => {
  afterEach(() => jest.useRealTimers());

  let service: DisciplinesService;

  const fn = () => jest.fn<Promise<any>, [any]>();

  const tx = {
    $queryRaw: fn(),
    $executeRaw: fn(),
    skill: { upsert: fn() },
    course: {
      create: fn(),
      update: fn(),
      findUniqueOrThrow: fn(),
      count: fn(),
      delete: fn(),
    },
    project: { count: fn() },
    courseProfessor: {
      deleteMany: fn(),
      create: fn(),
      findMany: fn(),
    },
    professor: { findFirst: fn() },
    courseSkill: { deleteMany: fn(), createMany: fn() },
    professorCatalogCourse: { findFirst: fn() },
  };
  const prisma = {
    professor: { findUnique: fn(), findFirst: fn() },
    course: { findFirst: fn(), findMany: fn(), findUnique: fn() },
    academicCalendar: { findFirst: fn() },
    courseProfessor: { count: fn() },
    $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
  };

  const matchQueue = {
    courseChanged: fn(),
    teacherJoined: fn(),
    teachersLeft: fn(),
    wake: fn(),
  };

  const course = (overrides: Record<string, unknown> = {}) => ({
    id: 10,
    professorId: 1,
    name: 'Extensão',
    code: 'IF1',
    semester: '2026.2',
    expectedLevel: NivelCurso.INTERMEDIARIO,
    enrolledStudents: 40,
    teamSize: 5,
    linkDeadline: null,
    midtermAt: null,
    finalAt: null,
    endsAt: null,
    catalogCourse: null,
    calendar: {
      isCurrent: true,
      startsAt: day('2026-08-03'),
      linkDeadline: day('2026-09-12'),
      midtermAt: day('2026-10-09'),
      finalAt: day('2026-11-27'),
      endsAt: day('2026-12-04'),
    },
    skills: [{ skill: { name: 'React' } }],
    coTeachers: [
      { professor: { name: 'Colega', user: { email: 'c@cin.ufpe.br' } } },
    ],
    _count: { projects: 2 },
    ...overrides,
  });

  const input: CreateDisciplineDto = {
    courseKey: 'extensao',
    students: 40,
    dates: {
      linkDeadline: '2027-04-09',
      midtermAt: '2027-05-07',
      finalAt: '2027-06-25',
      endsAt: '2027-07-02',
    },
  };

  const approved = (periods: (number | null)[], code: string | null) => ({
    catalogCourse: {
      id: 3,
      name: 'Extensão',
      code,
      programs: periods.map((period) => ({ period })),
    },
  });

  const uniqueViolation = () =>
    new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: '7',
    });

  beforeEach(async () => {
    jest.useFakeTimers({ now: new Date('2026-12-30T12:00:00Z') });
    jest.clearAllMocks();
    tx.professorCatalogCourse.findFirst.mockResolvedValue(approved([3], 'IF1'));
    prisma.professor.findUnique.mockResolvedValue({ id: 1 });
    prisma.course.findFirst.mockResolvedValue(course());
    prisma.academicCalendar.findFirst.mockResolvedValue({
      semester: '2026.2',
      startsAt: day('2026-08-03'),
    });
    tx.$queryRaw.mockResolvedValue([{ email: 'docente@ufpe.br' }]);
    tx.skill.upsert.mockImplementation(({ where }) =>
      Promise.resolve({ id: where.name.length }),
    );
    tx.course.create.mockResolvedValue(course());
    tx.course.update.mockResolvedValue(course());
    tx.course.findUniqueOrThrow.mockResolvedValue(course());
    tx.courseProfessor.findMany.mockResolvedValue([]);
    tx.professor.findFirst.mockResolvedValue({ id: 2 });

    const module = await Test.createTestingModule({
      providers: [
        DisciplinesService,
        { provide: PrismaService, useValue: prisma },
        { provide: MatchQueue, useValue: matchQueue },
      ],
    }).compile();
    service = module.get(DisciplinesService);
  });

  describe('leitura', () => {
    it('mapeia para o contrato: ids string, nível traduzido e derivados', async () => {
      prisma.course.findMany.mockResolvedValue([course()]);

      const [dto] = await service.list('7');

      expect(dto).toEqual({
        id: '10',
        name: 'Extensão',
        code: 'IF1',
        courseKey: null,
        dates: {
          linkDeadline: '2026-09-12',
          midtermAt: '2026-10-09',
          finalAt: '2026-11-27',
          endsAt: '2026-12-04',
        },
        semester: '2026.2',
        level: 'intermediate',
        students: 40,
        teamSize: 5,
        skills: ['React'],
        coTeachers: [{ email: 'c@cin.ufpe.br', name: 'Colega' }],
        activeProjects: 2,
        isCurrent: true,
      });
    });

    it('lista principal ou co-docente e conta só projetos que ocupam a turma', async () => {
      prisma.course.findMany.mockResolvedValue([]);

      await service.list('7');

      const args = prisma.course.findMany.mock.calls[0][0];
      expect(args.where).toEqual({
        OR: [{ professorId: 1 }, { coTeachers: { some: { professorId: 1 } } }],
      });
      expect(args.select._count.select.projects.where).toEqual(
        COUNTING_PROJECT,
      );
    });

    it('isCurrent é false quando o semestre não é o corrente', async () => {
      prisma.course.findMany.mockResolvedValue([
        course({ calendar: { isCurrent: false } }),
        course({ calendar: null }),
      ]);
      const dtos = await service.list('7');
      expect(dtos.map((d) => d.isCurrent)).toEqual([false, false]);
    });

    it('responde 404 para disciplina de terceiros', async () => {
      prisma.course.findFirst.mockResolvedValue(null);
      await expect(service.get('7', 99)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('responde 404 quando o token não tem perfil de docente', async () => {
      prisma.professor.findUnique.mockResolvedValue(null);
      await expect(service.list('7')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('não consulta o banco com userId inválido', async () => {
      await expect(service.list('abc')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.professor.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('monta a turma a partir da cadeira aprovada e do semestre corrente', async () => {
      const dto = await service.create('7', input);

      expect(
        tx.professorCatalogCourse.findFirst.mock.calls[0][0].where,
      ).toEqual({
        professorId: 1,
        status: 'APROVADO',
        catalogCourse: { key: 'extensao' },
      });
      expect(tx.course.create.mock.calls[0][0].data).toEqual({
        professorId: 1,
        catalogCourseId: 3,
        name: 'Extensão',
        code: 'IF1',
        semester: '2026.2',
        expectedLevel: NivelCurso.INICIANTE,
        enrolledStudents: 40,
        teamSize: 5,
        linkDeadline: day('2027-04-09'),
        midtermAt: day('2027-05-07'),
        finalAt: day('2027-06-25'),
        endsAt: day('2027-07-02'),
      });
      expect(tx.skill.upsert).not.toHaveBeenCalled();
      expect(dto.id).toBe('10');
    });

    it('limita a equipe ao tamanho da turma', async () => {
      await service.create('7', { ...input, students: 3 });

      expect(tx.course.create.mock.calls[0][0].data.teamSize).toBe(3);
    });

    it('devolve código vazio para cadeira sem código', async () => {
      tx.course.create.mockResolvedValue(course({ code: null }));

      await expect(service.create('7', input)).resolves.toMatchObject({
        code: '',
      });
    });

    it('recusa com 422 a cadeira que não é uma das aprovadas', async () => {
      tx.professorCatalogCourse.findFirst.mockResolvedValue(null);

      await expect(service.create('7', input)).rejects.toThrow(
        'Escolha uma das suas cadeiras aprovadas.',
      );
      expect(tx.course.create).not.toHaveBeenCalled();
    });

    it('recusa datas inválidas antes de gravar', async () => {
      await expect(
        service.create('7', {
          ...input,
          dates: { ...input.dates, linkDeadline: '2026-12-29' },
        }),
      ).rejects.toThrow('O prazo do SIGAA não pode ser antes de hoje.');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('falha com 409 claro quando não há semestre corrente', async () => {
      prisma.academicCalendar.findFirst.mockResolvedValue(null);
      await expect(service.create('7', input)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('traduz P2002 em 409', async () => {
      tx.course.create.mockRejectedValue(uniqueViolation());
      await expect(service.create('7', input)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('update', () => {
    it('atualiza turma que já tem vários projetos em aberto', async () => {
      prisma.course.findFirst.mockResolvedValue(
        course({ _count: { projects: 5 } }),
      );

      await service.update('7', 10, { name: 'Novo' });

      expect(tx.course.update).toHaveBeenCalled();
    });

    it('valida a equipe contra a turma já existente', async () => {
      await expect(
        service.update('7', 10, { students: 4 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('revincula as competências quando skills vem no corpo', async () => {
      await service.update('7', 10, { skills: ['Node'] });
      expect(tx.courseSkill.deleteMany).toHaveBeenCalledWith({
        where: { courseId: 10 },
      });
      expect(tx.courseSkill.createMany).toHaveBeenCalled();
    });

    it('não mexe nas competências quando skills não vem', async () => {
      await service.update('7', 10, { name: 'Novo' });
      expect(tx.courseSkill.deleteMany).not.toHaveBeenCalled();
    });

    it.each([{ name: 'Outro' }, { code: 'IF9' }])(
      'recusa %j em turma com cadeira do catálogo',
      async (change) => {
        prisma.course.findFirst.mockResolvedValue(
          course({ catalogCourse: { key: 'extensao' } }),
        );

        await expect(service.update('7', 10, change)).rejects.toThrow(
          'Nome e código vêm do catálogo e não mudam.',
        );
        expect(tx.course.update).not.toHaveBeenCalled();
      },
    );

    it('aceita esvaziar as competências', async () => {
      await service.update('7', 10, { skills: [] });

      expect(tx.courseSkill.deleteMany).toHaveBeenCalled();
      expect(tx.skill.upsert).not.toHaveBeenCalled();
    });

    it('mantém o prazo já vencido quando ele não muda', async () => {
      const dates = {
        linkDeadline: '2026-09-12',
        midtermAt: '2026-10-12',
        finalAt: '2026-11-27',
        endsAt: '2026-12-04',
      };

      await service.update('7', 10, { dates });

      expect(tx.course.update.mock.calls[0][0].data).toMatchObject({
        midtermAt: day('2026-10-12'),
      });
      await expect(
        service.update('7', 10, {
          dates: { ...dates, linkDeadline: '2026-09-13' },
        }),
      ).rejects.toThrow('O prazo do SIGAA não pode ser antes de hoje.');
    });

    it('recusa datas em turma de semestre encerrado', async () => {
      const closed = course();
      tx.course.findUniqueOrThrow.mockResolvedValueOnce({
        ...closed,
        calendar: { ...closed.calendar, isCurrent: false },
      });

      await expect(
        service.update('7', 10, { dates: input.dates }),
      ).rejects.toThrow('As datas só mudam em turma do semestre vigente.');
      expect(tx.course.update).not.toHaveBeenCalled();
    });

    it('responde 404 para quem não tem acesso', async () => {
      prisma.course.findFirst.mockResolvedValue(null);
      await expect(
        service.update('7', 10, { name: 'x' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('match', () => {
    it('pede o cálculo da turma criada, na mesma transação', async () => {
      await service.create('7', input);

      expect(matchQueue.courseChanged).toHaveBeenCalledWith(tx, 10);
      expect(matchQueue.wake).toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>]>([
      ['o nome', { name: 'Outra' }],
      ['o nível', { expectedLevel: NivelCurso.AVANCADO }],
      ['as competências', { skills: [{ skill: { name: 'Node' } }] }],
    ])('recalcula quando muda %s', async (_field, change) => {
      tx.course.update.mockResolvedValue(course(change));

      await service.update('7', 10, {});

      expect(matchQueue.courseChanged).toHaveBeenCalledWith(tx, 10);
    });

    it('não recalcula quando só muda o que o match não lê', async () => {
      tx.course.update.mockResolvedValue(course({ enrolledStudents: 50 }));

      await service.update('7', 10, { students: 50 });

      expect(matchQueue.courseChanged).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('recusa com 409 quando há qualquer projeto, inclusive encerrado', async () => {
      tx.project.count.mockResolvedValue(1);
      await expect(service.remove('7', 10)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(tx.course.delete).not.toHaveBeenCalled();
      expect(tx.project.count).toHaveBeenCalledWith({
        where: { courseId: 10 },
      });
    });

    it('exclui quando não há projeto', async () => {
      tx.project.count.mockResolvedValue(0);
      await service.remove('7', 10);
      expect(tx.course.delete).toHaveBeenCalledWith({ where: { id: 10 } });
    });
  });

  describe('inviteCoTeacher', () => {
    beforeEach(() => {
      prisma.professor.findFirst.mockResolvedValue({ id: 2, userId: 20 });
      tx.$queryRaw.mockResolvedValue([{ email: 'colega@cin.ufpe.br' }]);
      prisma.courseProfessor.count.mockResolvedValue(0);
      prisma.course.findUnique.mockResolvedValue(course());
    });

    it('normaliza o e-mail e cria o vínculo', async () => {
      await service.inviteCoTeacher('7', 10, '  Colega@CIN.UFPE.BR ');

      expect(prisma.professor.findFirst.mock.calls[0][0].where).toEqual({
        user: { email: 'colega@cin.ufpe.br' },
        signupStatus: 'APROVADO',
      });
      expect(tx.courseProfessor.create).toHaveBeenCalledWith({
        data: { courseId: 10, professorId: 2 },
      });
    });

    it.each(['a@ufpe.br', 'a@cin.ufpe.br', 'A@UFPE.BR'])(
      'aceita %s',
      async (e) => {
        await expect(
          service.inviteCoTeacher('7', 10, e),
        ).resolves.toBeDefined();
      },
    );

    it.each(['a@gmail.com', 'a@ufpe.br.com', 'a@xufpe.br', 'ufpe.br'])(
      'recusa %s com 400',
      async (e) => {
        await expect(service.inviteCoTeacher('7', 10, e)).rejects.toThrow(
          'Use o e-mail @ufpe.br ou @cin.ufpe.br do colega.',
        );
      },
    );

    it('recusa disciplina de outro semestre com 409', async () => {
      prisma.course.findFirst.mockResolvedValue(
        course({ calendar: { isCurrent: false }, semester: '2026.1' }),
      );
      await expect(
        service.inviteCoTeacher('7', 10, 'a@ufpe.br'),
      ).rejects.toThrow('Só turmas de 2026.2 aceitam convite.');
      expect(tx.courseProfessor.create).not.toHaveBeenCalled();
    });

    it('responde 404 para e-mail sem conta de docente', async () => {
      prisma.professor.findFirst.mockResolvedValue(null);
      await expect(
        service.inviteCoTeacher('7', 10, 'a@ufpe.br'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('recusa o próprio docente', async () => {
      prisma.professor.findFirst.mockResolvedValue({ id: 1 });
      await expect(
        service.inviteCoTeacher('7', 10, 'eu@ufpe.br'),
      ).rejects.toThrow('Você já é docente desta turma.');
    });

    it('recusa colega já vinculado', async () => {
      prisma.courseProfessor.count.mockResolvedValue(1);
      await expect(
        service.inviteCoTeacher('7', 10, 'a@ufpe.br'),
      ).rejects.toThrow('Este colega já está na turma.');
    });

    it('recusa convite ao docente principal feito por um co-docente', async () => {
      prisma.professor.findUnique.mockResolvedValue({ id: 5 });
      prisma.professor.findFirst.mockResolvedValue({ id: 1 });
      await expect(
        service.inviteCoTeacher('7', 10, 'a@ufpe.br'),
      ).rejects.toThrow('Este colega já está na turma.');
    });

    it('traduz corrida (P2002) em 409', async () => {
      tx.courseProfessor.create.mockRejectedValue(uniqueViolation());
      await expect(
        service.inviteCoTeacher('7', 10, 'a@ufpe.br'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('removeCoTeacher', () => {
    it('normaliza o e-mail e devolve a disciplina atualizada', async () => {
      tx.courseProfessor.deleteMany.mockResolvedValue({ count: 1 });
      tx.course.count.mockResolvedValue(0);
      prisma.course.findUnique.mockResolvedValue(course({ coTeachers: [] }));

      const dto = await service.removeCoTeacher('7', 10, ' C@CIN.UFPE.BR ');

      expect(
        tx.courseProfessor.deleteMany.mock.calls[0][0].where.professor,
      ).toEqual({
        user: { email: 'c@cin.ufpe.br' },
      });
      expect(dto.coTeachers).toEqual([]);
    });

    it('recusa remover o último co-docente quando o responsável já saiu', async () => {
      tx.courseProfessor.deleteMany.mockResolvedValue({ count: 1 });
      tx.course.count.mockResolvedValue(1);
      await expect(
        service.removeCoTeacher('7', 10, 'c@cin.ufpe.br'),
      ).rejects.toThrow(/Convide outro docente/);
    });

    it('responde 404 quando o colega não está vinculado', async () => {
      tx.courseProfessor.deleteMany.mockResolvedValue({ count: 0 });
      await expect(
        service.removeCoTeacher('7', 10, 'x@ufpe.br'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
