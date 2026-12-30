import { fakeSeats } from '../matchmaking/matchmaking.fake-spec';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { fakeNotices } from '../notices/notices.fake-spec';
import { Notices } from '../notices/notices.service';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EstagioProjeto, EtapaProjeto } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { OrgPortalService } from './orgPortal.service';

const dbProject = {
  id: 1,
  stage: EstagioProjeto.EM_NEGOCIACAO as EstagioProjeto,
  message: null,
  endedAt: null,
  endedBy: null,
  endReason: null,
  title: 'Painel das Feiras',
  createdAt: new Date(),
  agreedDeliverable: null,
  teams: 2,
  startDate: null,
  endDate: null,
  outcomeSummary: null,
  outcomeAdoption: null,
  deliveryConfirmedAt: null,
  deliveryComment: null,
  milestones: [{ step: EtapaProjeto.PARCIAL, dueAt: new Date(), doneAt: null }],
  course: {
    name: 'Desenvolvimento de Software',
    code: 'IF682',
    semester: '2026.2',
    professor: {
      name: 'Paola',
      department: 'CIn',
      phone: null,
      user: { email: 'paola@ufpe.br' },
    },
  },
  demand: { id: 10, title: 'Painel das Feiras' },
};

const notices = fakeNotices();

describe('OrgPortalService', () => {
  let service: OrgPortalService;

  const prisma = {
    partner: { findUnique: jest.fn(), findMany: jest.fn() },
    project: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      update: jest.fn(),
    },
    academicCalendar: { findUnique: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };

  const at = (stage: EstagioProjeto) =>
    prisma.project.findFirst.mockResolvedValue({ ...dbProject, stage });

  beforeEach(async () => {
    jest.resetAllMocks();
    prisma.partner.findUnique.mockResolvedValue({ id: 5 });
    prisma.project.update.mockResolvedValue(dbProject);
    prisma.$queryRaw.mockResolvedValue([{ email: 'renata@hc.br' }]);
    prisma.$transaction.mockImplementation(
      (run: (tx: typeof prisma) => unknown) => run(prisma),
    );
    const module = await Test.createTestingModule({
      providers: [
        OrgPortalService,
        { provide: Notices, useValue: notices },
        { provide: SeatTracker, useValue: fakeSeats() },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(OrgPortalService);
  });

  it('espelha o projeto com o contato do docente e etapas traduzidas', async () => {
    prisma.project.findFirst.mockResolvedValue(dbProject);
    const result = await service.findOne('2', 1);

    expect(result.professor).toEqual({
      name: 'Paola',
      department: 'CIn',
      phone: null,
      email: 'paola@ufpe.br',
    });
    expect(result.milestones[0].step).toBe('midterm');
  });

  it('não mostra o e-mail de docente que excluiu a conta', async () => {
    const { course } = dbProject;
    const professor = {
      ...course.professor,
      user: { email: 'b1f0@deleted.local' },
    };
    prisma.project.findFirst.mockResolvedValue({
      ...dbProject,
      course: { ...course, professor },
    });

    const result = await service.findOne('2', 1);

    expect(result.professor.email).toBe('');
  });

  it('ignora o co-docente apagado no meio da leitura', async () => {
    prisma.project.findFirst.mockResolvedValue({
      ...dbProject,
      course: {
        ...dbProject.course,
        coTeachers: [{ professor: null }, { professor: { name: 'Bento' } }],
      },
    });

    expect((await service.findOne('2', 1)).coTeachers).toEqual(['Bento']);
  });

  it('nunca seleciona a anotação pedagógica das etapas', async () => {
    prisma.project.findMany.mockResolvedValue([dbProject]);
    await service.findAll('2');

    expect(prisma.project.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          stage: { in: ['EM_NEGOCIACAO', 'REGISTRADA'] },
          demand: { partnerId: 5 },
        },
      }),
    );

    type FindManyArgs = {
      select: { milestones: { select: Record<string, boolean> } };
    };
    const [[{ select }]] = prisma.project.findMany.mock.calls as [
      [FindManyArgs],
    ];
    expect(select.milestones.select).not.toHaveProperty('note');
    expect(select.milestones.select).toEqual({
      step: true,
      dueAt: true,
      doneAt: true,
    });
  });

  it('só enxerga projetos das demandas da própria organização', async () => {
    prisma.project.findFirst.mockResolvedValue(null);
    await expect(service.findOne('2', 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.project.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1, demand: { partnerId: 5 } },
      }),
    );
  });

  it.each(['ENVIADA', 'RECUSADA', 'DESISTIDA'] as const)(
    'não mostra proposta %s como projeto',
    async (stage) => {
      at(stage);

      await expect(service.findOne('2', 1)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    },
  );

  it.each(['RECUSADA', 'DESISTIDA'] as const)(
    'não devolve o contato do docente depois de %s',
    async (stage) => {
      at('ENVIADA');
      prisma.project.update.mockResolvedValue({ ...dbProject, stage });

      const result = await service.refuse('2', 1);

      expect(result.professor).toStrictEqual({ name: 'Paola' });
    },
  );

  describe('confirmDelivery', () => {
    const closed = {
      ...dbProject,
      stage: EstagioProjeto.REGISTRADA,
      milestones: [
        {
          step: EtapaProjeto.ENCERRAMENTO,
          dueAt: new Date(),
          doneAt: new Date(),
        },
      ],
    };

    it('grava só a confirmação e o comentário', async () => {
      prisma.project.findFirst.mockResolvedValue(closed);

      await service.confirmDelivery('2', 1, '  Obrigada!  ');
      await service.confirmDelivery('2', 1, '   ');

      const saved = prisma.project.update.mock.calls as [{ data: object }][];
      expect(saved.map(([{ data }]) => data)).toEqual([
        {
          deliveryConfirmedAt: expect.any(Date) as Date,
          deliveryComment: 'Obrigada!',
        },
        {
          deliveryConfirmedAt: expect.any(Date) as Date,
          deliveryComment: null,
        },
      ]);
    });

    it.each([
      ['sem encerramento', { ...closed, milestones: [] }, 422],
      ['já confirmado', { ...closed, deliveryConfirmedAt: new Date() }, 422],
      ['em negociação', dbProject, 422],
      ['sem aceite', { ...dbProject, stage: EstagioProjeto.ENVIADA }, 404],
      ['recusado', { ...dbProject, stage: EstagioProjeto.RECUSADA }, 404],
      ['desistido', { ...dbProject, stage: EstagioProjeto.DESISTIDA }, 404],
    ])('%s: não grava', async (_, project, status) => {
      prisma.project.findFirst.mockResolvedValue(project);

      await expect(service.confirmDelivery('2', 1)).rejects.toMatchObject({
        status,
      });
      expect(prisma.project.update).not.toHaveBeenCalled();
    });
  });

  describe('accept', () => {
    const days = (n: number) => new Date(Date.now() + n * 86_400_000);
    const calendar = {
      startsAt: days(-30),
      endsAt: days(120),
      linkDeadline: days(30),
      midtermAt: days(60),
      finalAt: days(100),
    };
    const seats = (classLimit: number, taken: number) =>
      prisma.partner.findMany.mockResolvedValue([
        {
          classLimit,
          demands: [
            { id: 10, _count: { projects: 0 } },
            { id: 11, _count: { projects: taken } },
          ],
        },
      ]);

    beforeEach(() => {
      at('ENVIADA');
      seats(2, 1);
      prisma.academicCalendar.findUnique.mockResolvedValue(calendar);
      prisma.project.findUniqueOrThrow.mockResolvedValue({
        demand: { title: 'Painel das Feiras' },
        course: { name: 'Desenvolvimento de Software', enrolledStudents: 30 },
      });
    });

    it('põe em negociação e cria etapas, plano e carga horária', async () => {
      await service.accept('2', 1);

      type UpdateArgs = {
        data: {
          stage: string;
          startDate: Date;
          milestones: { create: { step: EtapaProjeto; dueAt: Date }[] };
          proposalSections: { create: unknown[] };
          workloads: { create: unknown[] };
        };
      };
      const [[{ data }]] = prisma.project.update.mock.calls as [[UpdateArgs]];
      expect(data.stage).toBe('EM_NEGOCIACAO');
      expect(data.startDate).toBe(calendar.startsAt);
      expect(data.milestones.create.map((m) => m.step)).toEqual([
        'PLANO',
        'KICKOFF',
        'SIGAA',
        'PARCIAL',
        'FINAL',
        'ENCERRAMENTO',
      ]);
      expect(data.milestones.create[2].dueAt).toBe(calendar.linkDeadline);
      expect(data.proposalSections.create).toHaveLength(6);
      expect(data.workloads.create).toHaveLength(3);
    });

    it('recusa quando outra demanda já tomou o último lugar', async () => {
      seats(2, 2);

      await expect(service.accept('2', 1)).rejects.toThrow(
        'O limite de turmas de vocês já foi atingido. Um lugar volta quando um projeto termina ou uma turma desiste.',
      );
      expect(prisma.project.update).not.toHaveBeenCalled();
    });

    it('recusa depois do prazo do semestre', async () => {
      prisma.academicCalendar.findUnique.mockResolvedValue({
        ...calendar,
        linkDeadline: days(-2),
      });

      await expect(service.accept('2', 1)).rejects.toThrow(/prazo/);
      expect(prisma.project.update).not.toHaveBeenCalled();
    });

    it('não aceita duas vezes', async () => {
      at('EM_NEGOCIACAO');
      await expect(service.accept('2', 1)).rejects.toThrow(/já foi aceita/);
    });
  });

  it.each([
    ['refuse', 'ENVIADA', 'RECUSADA'],
    ['withdraw', 'EM_NEGOCIACAO', 'DESISTIDA'],
  ] as const)(
    '%s guarda quem encerrou e o motivo',
    async (action, from, to) => {
      at(from);

      await service[action]('2', 1, ' Sem equipe agora. ');

      expect(prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            stage: to,
            endedAt: expect.any(Date) as Date,
            endedBy: 'ORGANIZACAO',
            endReason: 'Sem equipe agora.',
          },
        }),
      );
    },
  );
});
