import { NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EtapaProjeto, EtapaSubmissao, NivelCurso } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { PrismaService } from '../../database/prisma.service';
import { Adoption, MilestoneStep } from './projects.steps';
import { AVAILABLE_DEMAND } from './projects.rules';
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
  projects: [],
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
const projectWith = (done: EtapaProjeto[] = []) => ({
  id: 1,
  demandId: 10,
  course: baseCourse,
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

describe('ProjectsService', () => {
  let service: ProjectsService;

  const prisma = {
    professor: { findUnique: jest.fn() },
    demand: { findUnique: jest.fn(), updateMany: jest.fn() },
    demandWatcher: { deleteMany: jest.fn() },
    course: { findFirst: jest.fn() },
    academicCalendar: { findUnique: jest.fn() },
    project: {
      count: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      deleteMany: jest.fn(),
    },
    projectMilestone: { updateMany: jest.fn() },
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
    prisma.professor.findUnique.mockResolvedValue({ id: 7 });
    // A mesma resposta serve à trava da conta e à da demanda.
    prisma.$queryRaw.mockResolvedValue([
      { email: 'paola@ufpe.br', stage: EtapaSubmissao.PUBLICADA },
    ]);

    const module = await Test.createTestingModule({
      providers: [
        ProjectsService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = module.get(ProjectsService);
  });

  describe('adopt', () => {
    const dto = { demandId: 10, courseId: 3, teams: 2 };

    beforeEach(() => {
      prisma.demand.findUnique.mockResolvedValue(baseDemand);
      prisma.course.findFirst.mockResolvedValue(baseCourse);
      prisma.academicCalendar.findUnique.mockResolvedValue(calendar);
      prisma.project.create.mockImplementation(
        ({ data }: { data: { milestones: unknown } }) => ({
          ...projectWith(),
          data,
        }),
      );
    });

    it('trava turma e demanda antes de conferir se ela está disponível', async () => {
      await service.adopt('1', dto);

      const locked = prisma.$queryRaw.mock.calls.map(
        ([sql]) => /FROM "(\w+)"/.exec(sql.join('?'))?.[1],
      );
      expect(locked).toEqual(['users', 'courses', 'demands']);
      expect(prisma.$queryRaw.mock.calls[2][1]).toBe(10);
      expect(prisma.$queryRaw.mock.invocationCallOrder[2]).toBeLessThan(
        prisma.demand.findUnique.mock.invocationCallOrder[0],
      );
    });

    it('cria o projeto com 6 etapas, plano e carga horária', async () => {
      await service.adopt('1', dto);

      type CreateArgs = {
        data: {
          title: string;
          milestones: { create: { step: EtapaProjeto; dueAt: Date }[] };
          proposalSections: { create: unknown[] };
          workloads: { create: unknown[] };
        };
      };
      const [[{ data }]] = prisma.project.create.mock.calls as [[CreateArgs]];

      expect(data.title).toBe('Painel das Feiras');
      expect(data.milestones.create.map((m) => m.step)).toEqual(ETAPAS);
      expect(data.milestones.create[2].dueAt).toBe(calendar.linkDeadline);
      expect(data.milestones.create[3].dueAt).toBe(calendar.midtermAt);
      expect(data.proposalSections.create.length).toBeGreaterThan(0);
      expect(data.workloads.create.length).toBeGreaterThan(0);
    });

    it('leva a demanda publicada sem exigir nada além das regras da turma', async () => {
      await service.adopt('1', dto);

      expect(prisma.project.create).toHaveBeenCalledTimes(1);
      expect(prisma.demandWatcher.deleteMany).toHaveBeenCalledWith({
        where: { demandId: 10, professorId: 7 },
      });
    });

    it('trata demanda não publicada como inexistente', async () => {
      prisma.demand.findUnique.mockResolvedValue({
        ...baseDemand,
        stage: EtapaSubmissao.RASCUNHO,
      });
      await expect(service.adopt('1', dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.project.create).not.toHaveBeenCalled();
    });

    it('leva de novo a demanda cujos projetos já encerraram', async () => {
      prisma.demand.findUnique.mockResolvedValue({
        ...baseDemand,
        projects: [
          projectWith([EtapaProjeto.ENCERRAMENTO]),
          projectWith([EtapaProjeto.ENCERRAMENTO]),
        ],
      });

      await service.adopt('1', dto);

      expect(prisma.project.create).toHaveBeenCalledTimes(1);
    });

    it('não disfarça outras falhas de escrita', async () => {
      const failure = new Error('conexão perdida');
      prisma.project.create.mockRejectedValue(failure);

      await expect(service.adopt('1', dto)).rejects.toBe(failure);
    });

    it.each([
      ['responsável pela disciplina', 7, [], 'Você'],
      ['co-docente da disciplina', 99, [7], 'Você'],
      ['de fora da disciplina', 99, [], 'Outro docente'],
    ])(
      'rejeita demanda já levada, para docente %s',
      async (_, professorId, coTeacherIds: number[], subject) => {
        prisma.demand.findUnique.mockResolvedValue({
          ...baseDemand,
          projects: [
            projectWith([EtapaProjeto.ENCERRAMENTO]),
            {
              ...projectWith(),
              course: {
                professorId,
                coTeachers: coTeacherIds.map((id) => ({ professorId: id })),
              },
            },
          ],
        });

        await expect(service.adopt('1', dto)).rejects.toThrow(
          new BusinessRuleException(
            `${subject} já levou esta demanda para uma disciplina.`,
          ),
        );
        expect(prisma.project.create).not.toHaveBeenCalled();
      },
    );

    it('não limita quantos projetos a turma tem', async () => {
      await service.adopt('1', dto);
      prisma.demand.findUnique.mockResolvedValue({ ...baseDemand, id: 11 });
      await service.adopt('1', { ...dto, demandId: 11 });

      expect(prisma.project.create).toHaveBeenCalledTimes(2);
      expect(prisma.project.count).not.toHaveBeenCalled();
    });

    it('rejeita demanda acima do nível do curso', async () => {
      prisma.demand.findUnique.mockResolvedValue({
        ...baseDemand,
        level: NivelCurso.AVANCADO,
      });
      await expect(service.adopt('1', dto)).rejects.toThrow(/nível/);
    });

    it('rejeita adoção após o prazo semestral', async () => {
      prisma.academicCalendar.findUnique.mockResolvedValue({
        ...calendar,
        linkDeadline: future(-1),
      });
      await expect(service.adopt('1', dto)).rejects.toThrow(/prazo/);
    });

    it('rejeita mais equipes do que a turma comporta', async () => {
      await expect(
        service.adopt('1', { ...dto, teams: 8 }),
      ).rejects.toBeInstanceOf(BusinessRuleException);
    });

    it('trata disciplina de outro docente como inexistente', async () => {
      prisma.course.findFirst.mockResolvedValue(null);
      await expect(service.adopt('1', dto)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('updatePlan', () => {
    it('edita o texto das seções', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      await service.updatePlan('1', 1, {
        sections: [{ order: 2, text: 'Nova justificativa' }],
      });
      expect(prisma.proposalSection.update).toHaveBeenCalledWith({
        where: { id: 2 },
        data: { text: 'Nova justificativa' },
      });
    });

    it('grava as seções por id, seja qual for a ordem do pedido', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      await service.updatePlan('1', 1, {
        sections: [
          { order: 2, text: 'b' },
          { order: 1, text: 'a' },
        ],
      });
      expect(prisma.proposalSection.update.mock.calls).toEqual([
        [{ where: { id: 1 }, data: { text: 'a' } }],
        [{ where: { id: 2 }, data: { text: 'b' } }],
      ]);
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
      prisma.projectMilestone.updateMany.mockResolvedValue({ count: 1 });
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
      expect(prisma.projectMilestone.updateMany).toHaveBeenCalledWith({
        where: { id: 1, doneAt: null },
        data: { doneAt: expect.any(Date) as Date, note: 'anotação interna' },
      });
    });

    it('exige o código do SIGAA e o grava no projeto', async () => {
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
        expect.objectContaining({ data: { sigaaCode: 'PJ-123' } }),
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
      expect(prisma.demand.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: [10] },
          partner: { accountDeletedAt: { not: null } },
          ...AVAILABLE_DEMAND,
        },
        data: { stage: EtapaSubmissao.RASCUNHO },
      });
    });

    it('não conclui a mesma etapa duas vezes', async () => {
      prisma.project.findFirst.mockResolvedValue(
        projectWith([EtapaProjeto.PLANO]),
      );
      await expect(
        service.completeMilestone('1', 1, MilestoneStep.PLAN, {}),
      ).rejects.toThrow(/já foi concluída/);
    });

    it.each([
      ['a etapa foi concluída', 1, BusinessRuleException],
      ['o projeto foi apagado', 0, NotFoundException],
    ])('recusa quando %s por outro pedido', async (_, projects, error) => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      prisma.projectMilestone.updateMany.mockResolvedValue({ count: 0 });
      prisma.project.count.mockResolvedValue(projects);

      await expect(
        service.completeMilestone('1', 1, MilestoneStep.PLAN, {}),
      ).rejects.toBeInstanceOf(error);
      expect(prisma.project.update).not.toHaveBeenCalled();
    });
  });

  describe('withdraw', () => {
    it('remove o projeto, o que devolve a demanda ao cardápio', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      prisma.project.findMany.mockResolvedValue([{ id: 1, demandId: 10 }]);
      prisma.project.deleteMany.mockResolvedValue({ count: 1 });
      await service.withdraw('1', 1);
      expect(prisma.project.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [1] } },
      });
    });

    it('responde 404 quando o projeto já foi apagado por outro pedido', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      prisma.project.findMany.mockResolvedValue([]);
      prisma.project.deleteMany.mockResolvedValue({ count: 0 });
      prisma.project.count.mockResolvedValue(0);
      await expect(service.withdraw('1', 1)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('rejeita a desistência após o SIGAA', async () => {
      prisma.project.findFirst.mockResolvedValue(projectWith());
      prisma.project.findMany.mockResolvedValue([]);
      prisma.project.deleteMany.mockResolvedValue({ count: 0 });
      prisma.project.count.mockResolvedValue(1);
      await expect(service.withdraw('1', 1)).rejects.toBeInstanceOf(
        BusinessRuleException,
      );
    });
  });

  describe('escopo do docente', () => {
    it('trata projeto de outro docente como inexistente', async () => {
      prisma.project.findFirst.mockResolvedValue(null);
      await expect(service.findOne('1', 99)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
