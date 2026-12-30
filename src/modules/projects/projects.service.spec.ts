import {
  fakeSeats,
  fakeMatchQueue,
} from '../matchmaking/matchmaking.fake-spec';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { fakeNotices } from '../notices/notices.fake-spec';
import { Notices } from '../notices/notices.service';
import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  NivelCurso,
} from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { PrismaService } from '../../database/prisma.service';
import { Adoption, MilestoneStep } from './projects.steps';
import { COUNTING_PROJECT } from './projects.rules';
import { ProjectsService } from './projects.service';

const ETAPAS = [
  EtapaProjeto.PLANO,
  EtapaProjeto.KICKOFF,
  EtapaProjeto.SIGAA,
  EtapaProjeto.PARCIAL,
  EtapaProjeto.FINAL,
  EtapaProjeto.ENCERRAMENTO,
];

const future = (days: number) => new Date(Date.now() + days * 86_400_000);

const calendar = {
  startsAt: future(-30),
  endsAt: future(120),
  linkDeadline: future(30),
  midtermAt: future(60),
  finalAt: future(100),
};

const baseDemand = {
  id: 10,
  title: 'Painel das Feiras',
  level: NivelCurso.INTERMEDIARIO,
  stage: EtapaSubmissao.PUBLICADA,
  partner: { accountDeletedAt: null as Date | null },
};

const baseCourse = {
  id: 3,
  professorId: 7,
  semester: '2026.2',
  enrolledStudents: 35,
  teamSize: 5,
  expectedLevel: NivelCurso.INTERMEDIARIO,
};

/** Projeto do docente com as etapas informadas já concluídas. */
const projectWith = (
  done: EtapaProjeto[] = [],
  stage: EstagioProjeto = done.includes(EtapaProjeto.SIGAA)
    ? EstagioProjeto.REGISTRADA
    : EstagioProjeto.EM_NEGOCIACAO,
) => ({
  id: 1,
  stage,
  message: null,
  endedAt: null,
  endedBy: null,
  endReason: null,
  demandId: 10,
  course: baseCourse,
  demand: {
    id: 10,
    title: 'Painel das Feiras',
    partnerId: 5,
    level: NivelCurso.INTERMEDIARIO,
    partner: { accountDeletedAt: null as Date | null },
  },
  milestones: ETAPAS.map((step, i) => ({
    id: i + 1,
    step,
    dueAt: future(i),
    doneAt: done.includes(step) ? new Date() : null,
    note: null,
  })),
  proposalSections: [
    { id: 1, order: 1, title: 'Resumo', limit: 10, text: '' },
    { id: 2, order: 2, title: 'Justificativa', limit: 2000, text: '' },
  ],
  workloads: [],
  outcomeAdoption: null,
});

/** Organização sem limite definido, com `taken` turmas na demanda 10. */
const load = (taken: number) => ({
  classLimit: null,
  accountDeletedAt: null,
  demands: [{ id: 10, _count: { projects: taken } }],
});

const notices = fakeNotices();

describe('ProjectsService', () => {
  let service: ProjectsService;

  const prisma = {
    professor: { findUnique: jest.fn() },
    demand: { findUnique: jest.fn(), updateMany: jest.fn() },
    triageAnswer: { deleteMany: jest.fn() },
    demandQuestion: { updateMany: jest.fn() },
    partner: { findMany: jest.fn() },
    demandWatcher: { deleteMany: jest.fn() },
    course: { findFirst: jest.fn() },
    academicCalendar: { findUnique: jest.fn() },
    project: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
    },
    projectMilestone: { update: jest.fn() },
    proposalSection: { update: jest.fn() },
    $queryRaw: jest.fn<Promise<unknown>, [TemplateStringsArray, number]>(),
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    prisma.$transaction.mockImplementation((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: typeof prisma) => unknown)(prisma)
        : Promise.all(arg as unknown[]),
    );
    prisma.professor.findUnique.mockResolvedValue({ id: 7, userId: 1 });
    prisma.$queryRaw.mockResolvedValue([{ email: 'paola@ufpe.br' }]);

    const module = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: Notices, useValue: notices },
        { provide: SeatTracker, useValue: fakeSeats() },
        { provide: MatchQueue, useValue: fakeMatchQueue() },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(ProjectsService);
  });

  describe('propose', () => {
    const dto = { demandId: 10, courseId: 3, teams: 2 };

    beforeEach(() => {
      prisma.demand.findUnique.mockResolvedValue(baseDemand);
      prisma.course.findFirst.mockResolvedValue(baseCourse);
      prisma.academicCalendar.findUnique.mockResolvedValue(calendar);
      prisma.project.findMany.mockResolvedValue([]);
      prisma.partner.findMany.mockResolvedValue([load(0)]);
      prisma.project.create.mockResolvedValue({
        ...projectWith([], EstagioProjeto.ENVIADA),
        milestones: [],
      });
    });

    it('cria só a proposta: etapas, plano e datas nascem no aceite', async () => {
      const result = await service.propose('1', {
        ...dto,
        message: '  Temos turma cheia.  ',
      });

      expect(prisma.project.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            demandId: 10,
            courseId: 3,
            title: 'Painel das Feiras',
            message: 'Temos turma cheia.',
            messageAuthorId: 7,
            teams: 2,
          },
        }),
      );
      expect(result.stage).toBe('sent');
      expect(prisma.demandWatcher.deleteMany).toHaveBeenCalledWith({
        where: { demandId: 10, professorId: 7 },
      });
    });

    it('trata demanda não publicada como inexistente', async () => {
      prisma.demand.findUnique.mockResolvedValue({
        ...baseDemand,
        stage: EtapaSubmissao.RASCUNHO,
      });
      await expect(service.propose('1', dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it('trava conta, turma e organização, nesta ordem, antes de decidir', async () => {
      await service.propose('1', dto);

      const locked = prisma.$queryRaw.mock.calls.map(
        ([sql]) => /FROM "(\w+)"/.exec(sql.join('?'))?.[1],
      );
      expect(locked).toEqual(['users', 'courses', 'partners']);
      expect(prisma.$queryRaw.mock.calls[2][1]).toBe(10);
      for (const read of [prisma.project.findMany, prisma.partner.findMany]) {
        expect(prisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(
          read.mock.invocationCallOrder[0],
        );
      }
    });

    it('rejeita demanda de organização que excluiu a conta', async () => {
      prisma.demand.findUnique.mockResolvedValue({
        ...baseDemand,
        partner: { accountDeletedAt: new Date() },
      });

      await expect(service.propose('1', dto)).rejects.toThrow(/saiu/);
      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it.each([
      ['recusada', projectWith([], EstagioProjeto.RECUSADA), /já recusou/],
      [
        'com proposta enviada',
        projectWith([], EstagioProjeto.ENVIADA),
        /esperando resposta/,
      ],
      ['em negociação', projectWith(), /já está nesta demanda/],
    ])('rejeita turma %s nesta demanda', async (_, previous, message) => {
      prisma.project.findMany.mockResolvedValue([previous]);

      await expect(service.propose('1', dto)).rejects.toThrow(message);
      expect(prisma.project.findMany.mock.calls[0]).toEqual([
        expect.objectContaining({ where: { demandId: 10, courseId: 3 } }),
      ]);
      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it.each([
      ['desistiu', projectWith([], EstagioProjeto.DESISTIDA)],
      ['já encerrou', projectWith(ETAPAS, EstagioProjeto.REGISTRADA)],
    ])('aceita de novo a turma que %s', async (_, previous) => {
      prisma.project.findMany.mockResolvedValue([previous]);

      await service.propose('1', dto);

      expect(prisma.project.create).toHaveBeenCalledTimes(1);
    });

    it('rejeita demanda de organização sem lugar', async () => {
      prisma.partner.findMany.mockResolvedValue([load(1)]);

      await expect(service.propose('1', dto)).rejects.toThrow(
        /todas as turmas/,
      );
    });

    it('não disfarça outras falhas de escrita', async () => {
      const failure = new Error('conexão perdida');
      prisma.project.create.mockRejectedValue(failure);

      await expect(service.propose('1', dto)).rejects.toBe(failure);
    });

    it('rejeita demanda acima do nível do curso', async () => {
      prisma.demand.findUnique.mockResolvedValue({
        ...baseDemand,
        level: NivelCurso.AVANCADO,
      });
      await expect(service.propose('1', dto)).rejects.toThrow(/nível/);
    });

    it('rejeita proposta após o prazo semestral', async () => {
      prisma.academicCalendar.findUnique.mockResolvedValue({
        ...calendar,
        linkDeadline: future(-2),
      });
      await expect(service.propose('1', dto)).rejects.toThrow(/prazo/);
    });

    it('rejeita mais equipes do que a turma comporta', async () => {
      await expect(
        service.propose('1', { ...dto, teams: 8 }),
      ).rejects.toBeInstanceOf(BusinessRuleException);
    });

    it('trata disciplina de outro docente como inexistente', async () => {
      prisma.course.findFirst.mockResolvedValue(null);
      await expect(service.propose('1', dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  it.each([
    ['ENVIADA', /espera a resposta/],
    ['RECUSADA', /recusada/],
    ['DESISTIDA', /desistência/],
  ] as const)(
    'não mexe em plano nem etapa de proposta %s',
    async (stage, message) => {
      prisma.project.findFirst.mockResolvedValue(projectWith([], stage));

      await expect(
        service.updatePlan('1', 1, { sections: [{ order: 1, text: 'x' }] }),
      ).rejects.toThrow(message);
      await expect(
        service.completeMilestone('1', 1, MilestoneStep.PLAN, {}),
      ).rejects.toThrow(message);
      expect(prisma.project.update).not.toHaveBeenCalled();
      expect(prisma.proposalSection.update).not.toHaveBeenCalled();
    },
  );

  describe('updateTeams', () => {
    beforeEach(() => {
      prisma.project.update.mockResolvedValue(projectWith());
    });

    it.each(['ENVIADA', 'EM_NEGOCIACAO', 'REGISTRADA'] as const)(
      'ajusta as equipes em %s',
      async (stage) => {
        prisma.project.findFirst.mockResolvedValue(projectWith([], stage));
        await service.updateTeams('1', 1, { teams: 3 });
        expect(prisma.project.update).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['RECUSADA', 'DESISTIDA'] as const)(
      'não ajusta as equipes em %s',
      async (stage) => {
        prisma.project.findFirst.mockResolvedValue(projectWith([], stage));
        await expect(
          service.updateTeams('1', 1, { teams: 3 }),
        ).rejects.toBeInstanceOf(BusinessRuleException);
        expect(prisma.project.update).not.toHaveBeenCalled();
      },
    );
  });

  describe('updatePlan', () => {
    it('edita o texto das seções', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      prisma.project.findUniqueOrThrow.mockResolvedValue(projectWith());
      await service.updatePlan('1', 1, {
        sections: [{ order: 2, text: 'Nova justificativa' }],
      });
      expect(prisma.proposalSection.update).toHaveBeenCalledWith({
        where: { id: 2 },
        data: { text: 'Nova justificativa' },
      });
    });

    it('bloqueia a edição após concluir o SIGAA', async () => {
      prisma.project.findFirst.mockResolvedValue(
        projectWith([
          EtapaProjeto.PLANO,
          EtapaProjeto.KICKOFF,
          EtapaProjeto.SIGAA,
        ]),
      );
      await expect(
        service.updatePlan('1', 1, { sections: [{ order: 1, text: 'x' }] }),
      ).rejects.toBeInstanceOf(BusinessRuleException);
      expect(prisma.proposalSection.update).not.toHaveBeenCalled();
    });

    it('rejeita texto acima do limite da seção', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      await expect(
        service.updatePlan('1', 1, {
          sections: [{ order: 1, text: 'x'.repeat(11) }],
        }),
      ).rejects.toThrow(/limite/);
    });
  });

  describe('completeMilestone', () => {
    beforeEach(() => {
      prisma.project.update.mockResolvedValue(projectWith());
    });

    it('exige a ordem sequencial das etapas', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      await expect(
        service.completeMilestone('1', 1, MilestoneStep.KICKOFF, {}),
      ).rejects.toThrow(/plan/);
    });

    it('conclui a primeira etapa', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      await service.completeMilestone('1', 1, MilestoneStep.PLAN, {
        note: 'anotação interna',
      });
      expect(prisma.projectMilestone.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { doneAt: expect.any(Date) as Date, note: 'anotação interna' },
      });
    });

    it('exige o código do SIGAA e registra o projeto', async () => {
      prisma.project.findFirst.mockResolvedValue(
        projectWith([EtapaProjeto.PLANO, EtapaProjeto.KICKOFF]),
      );
      await expect(
        service.completeMilestone('1', 1, MilestoneStep.SIGAA, {}),
      ).rejects.toBeInstanceOf(BusinessRuleException);

      await service.completeMilestone('1', 1, MilestoneStep.SIGAA, {
        sigaaCode: 'PJ-123',
      });
      expect(prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { sigaaCode: 'PJ-123', stage: 'REGISTRADA' },
        }),
      );
    });

    it('no encerramento, registra resumo e nível de adoção', async () => {
      prisma.project.findFirst.mockResolvedValue(
        projectWith(ETAPAS.slice(0, 5)),
      );
      await expect(
        service.completeMilestone('1', 1, MilestoneStep.CLOSING, {}),
      ).rejects.toBeInstanceOf(BusinessRuleException);

      await service.completeMilestone('1', 1, MilestoneStep.CLOSING, {
        outcome: { summary: 'Em uso na ONG', adoption: Adoption.IN_USE },
      });
      expect(prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { outcomeSummary: 'Em uso na ONG', outcomeAdoption: 'EM_USO' },
        }),
      );
    });

    it('não conclui a mesma etapa duas vezes', async () => {
      prisma.project.findFirst.mockResolvedValue(
        projectWith([EtapaProjeto.PLANO]),
      );
      await expect(
        service.completeMilestone('1', 1, MilestoneStep.PLAN, {}),
      ).rejects.toThrow(/já foi concluída/);
    });
  });

  describe('withdraw', () => {
    it.each(['ENVIADA', 'EM_NEGOCIACAO'] as const)(
      'guarda a desistência a partir de %s',
      async (stage) => {
        prisma.project.findFirst.mockResolvedValue(projectWith([], stage));
        prisma.project.update.mockResolvedValue(projectWith([], 'DESISTIDA'));

        await service.withdraw('1', 1, '  A turma fechou. ');

        expect(prisma.project.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 1 },
            data: {
              stage: 'DESISTIDA',
              endedAt: expect.any(Date) as Date,
              endedBy: 'DOCENTE',
              endReason: 'A turma fechou.',
              endReasonAuthor: { connect: { id: 7 } },
            },
          }),
        );
      },
    );

    it.each(['REGISTRADA', 'RECUSADA', 'DESISTIDA'] as const)(
      'rejeita a desistência a partir de %s',
      async (stage) => {
        prisma.project.findFirst.mockResolvedValue(projectWith([], stage));
        await expect(service.withdraw('1', 1)).rejects.toBeInstanceOf(
          BusinessRuleException,
        );
        expect(prisma.project.update).not.toHaveBeenCalled();
      },
    );

    it('não devolve ao cardápio a demanda de quem excluiu a conta', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      prisma.project.update.mockResolvedValue(projectWith([], 'DESISTIDA'));

      await service.withdraw('1', 1);

      expect(prisma.demand.updateMany).toHaveBeenCalledWith({
        where: {
          AND: [
            { id: 10 },
            {
              stage: { not: 'RASCUNHO' },
              partner: { accountDeletedAt: { not: null } },
              projects: { none: COUNTING_PROJECT },
            },
          ],
        },
        data: { stage: 'RASCUNHO' },
      });
    });

    it('decide pelo que relê depois da trava', async () => {
      prisma.project.findFirst
        .mockResolvedValueOnce(projectWith([], 'EM_NEGOCIACAO'))
        .mockResolvedValueOnce(projectWith([], 'REGISTRADA'));

      await expect(service.withdraw('1', 1)).rejects.toThrow(/registrado/);
    });
  });

  it.each(['ENVIADA', 'EM_NEGOCIACAO', 'DESISTIDA'] as const)(
    'avisa que a organização saiu em %s, e só quando ela saiu',
    async (stage) => {
      const project = projectWith([], stage);
      prisma.project.findFirst.mockResolvedValueOnce(project);
      const active = await service.findOne('1', 1);
      expect(active).not.toHaveProperty('organizationDeparted');
      expect(active.demand).not.toHaveProperty('partner');

      project.demand.partner.accountDeletedAt = new Date();
      prisma.project.findFirst.mockResolvedValueOnce(project);
      const departed = await service.findOne('1', 1);
      expect(departed.organizationDeparted).toBe(true);
    },
  );

  describe('escopo do docente', () => {
    it('trata projeto de outro docente como inexistente', async () => {
      prisma.project.findFirst.mockResolvedValue(null);
      await expect(service.findOne('1', 99)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
