import { fakeNotices } from '../notices/notices.fake-spec';
import { Notices } from '../notices/notices.service';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  ForcaMatch,
  NivelCurso,
  TipoParceiro,
  ViabilidadeEscopo,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CLOSED_PROJECT } from '../projects/projects.rules';
import { DemandsService } from './demands.service';
import { InvitationThreshold } from '../matchmaking/invitationThreshold';

const notices = fakeNotices();

describe('DemandsService', () => {
  let service: DemandsService;

  const mockProfessor = {
    id: 10,
    userId: 1,
    name: 'Paola Accioly',
    department: 'Centro de Informática',
    user: {
      id: 1,
      email: 'paola.accioly@ufpe.br',
    },
  };

  const mockOtherProfessor = {
    id: 20,
    userId: 2,
    name: 'Luiz Morais',
    department: 'Centro de Informática',
    user: {
      id: 2,
      email: 'luiz.morais@ufpe.br',
    },
  };

  const mockPartner = {
    id: 5,
    name: 'Hospital das Clínicas',
    type: TipoParceiro.ORGAO_PUBLICO,
    location: 'Recife',
    about: 'Hospital universitário',
    audience: 'Pacientes SUS',
    site: 'hc.ufpe.br',
    meetingCadence: 'Quinzenal',
    onSiteVisit: 'Sim',
    logo: 'data:image/png;base64,logo',
    cover: 'data:image/png;base64,cover',
    focalName: 'Renata Vasconcelos',
    demands: [],
  };

  const createMockDemand = (overrides: Record<string, unknown> = {}) => ({
    id: 1,
    partnerId: 5,
    title: 'Fila de consultas do interior',
    problem: 'Problema na fila',
    description: 'Descrição completa',
    affectedAudience: 'Pacientes do SUS',
    expectedOutcome: 'Protótipo',
    level: NivelCurso.INTERMEDIARIO,
    scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
    scopeNote: 'Nota de escopo',
    meetingCadence: 'Quinzenal',
    constraints: ['sensitive-data'],
    offers: ['Dados anonimizados'],
    stage: EtapaSubmissao.PUBLICADA,
    publishedAt: new Date('2026-08-18T10:00:00Z'),
    createdAt: new Date('2026-08-18T10:00:00Z'),
    updatedAt: new Date('2026-08-18T10:00:00Z'),
    partner: mockPartner,
    skills: [
      { skill: { id: 1, name: 'Engenharia de software' } },
      { skill: { id: 2, name: 'Banco de dados' } },
    ],
    references: [
      {
        id: 1,
        demandId: 1,
        name: 'SISREG',
        description: 'Sistema nacional',
        url: 'https://sisreg.gov.br',
      },
    ],
    questions: [],
    watchers: [],
    invitations: [],
    matches: [],
    projects: [],
    ...overrides,
  });

  const prisma = {
    demand: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    demandWatcher: {
      findUnique: jest.fn(),
      createMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    demandQuestion: {
      create: jest.fn(),
    },
    demandInvitation: {
      findMany: jest.fn(),
    },
    professor: {
      findUnique: jest.fn(),
    },
    partner: {
      findMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  /** Ocupa as demandas informadas de uma organização sem limite definido. */
  const occupy = (...taken: number[]) =>
    prisma.partner.findMany.mockResolvedValue([
      {
        classLimit: null,
        demands: [1, 2, 3].map((id) => ({
          id,
          _count: { projects: taken.includes(id) ? 1 : 0 },
        })),
      },
    ]);

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.demandInvitation.findMany.mockResolvedValue([]);
    occupy();
    prisma.$queryRaw.mockResolvedValue([{ email: 'paola.accioly@ufpe.br' }]);
    prisma.$transaction.mockImplementation(
      (write: (tx: typeof prisma) => unknown) => write(prisma),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DemandsService,
        { provide: Notices, useValue: notices },
        {
          provide: InvitationThreshold,
          useValue: { strengths: [ForcaMatch.FORTE] },
        },
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<DemandsService>(DemandsService);
  });

  describe('getMenu', () => {
    it('deve retornar apenas demandas publicadas com lugar', async () => {
      occupy(2);
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      prisma.demand.findMany.mockResolvedValue([
        createMockDemand({ id: 1, title: 'Demanda Aberta' }),
      ]);

      const result = await service.getMenu('1');

      expect(prisma.demand.findMany).toHaveBeenCalledWith({
        where: {
          stage: EtapaSubmissao.PUBLICADA,
          id: { in: [1, 3] },
        },
        include: expect.any(Object) as Record<string, unknown>,
        orderBy: [
          { publishedAt: { sort: 'desc', nulls: 'last' } },
          { id: 'desc' },
        ],
      });

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('1');
      expect(result[0].status).toBe('open');
      expect(result[0]).not.toHaveProperty('reservation');
      expect(result[0].organization.name).toBe('Hospital das Clínicas');
      expect(result[0].organization.type).toBe('Órgão público');
      expect(result[0].skills).toEqual([
        'Engenharia de software',
        'Banco de dados',
      ]);
      expect(result[0].level).toBe('intermediate');
      expect(result[0].scopeFit).toBe('fits');
    });

    it('deve marcar watching e filtrar convite direcionado ao professor logado', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      const demandWithWatcherAndInvitation = createMockDemand({
        id: 3,
        watchers: [{ demandId: 3, professorId: mockProfessor.id }],
        invitations: [
          {
            id: 1,
            demandId: 3,
            professorId: mockProfessor.id,
            fromName: 'Kiev Santos, L.E.I.',
            message: 'Demanda indicada para sua turma',
            sentAt: new Date('2026-08-20T10:00:00Z'),
          },
          {
            id: 2,
            demandId: 3,
            professorId: mockOtherProfessor.id,
            fromName: 'Kiev Santos, L.E.I.',
            message: 'Convite para outro docente',
            sentAt: new Date('2026-08-20T10:00:00Z'),
          },
        ],
      });

      prisma.demand.findMany.mockResolvedValue([
        demandWithWatcherAndInvitation,
      ]);

      const result = await service.getMenu('1');

      expect(result[0].watching).toBe(true);
      expect(result[0].invitation).toBeDefined();
      expect(result[0].invitation?.to).toBe('paola.accioly@ufpe.br');
      expect(result[0].invitation?.from).toBe('Kiev Santos, L.E.I.');
      expect(result[0].invitation?.message).toBe(
        'Demanda indicada para sua turma',
      );
    });
  });

  it.each([
    ['responsável', { professorId: 1, coTeachers: [] }],
    ['colega da turma', { professorId: 2, coTeachers: [{ professorId: 1 }] }],
  ])(
    'não devolve o convite a quem já levou a demanda como %s',
    async (_, course) => {
      prisma.professor.findUnique.mockResolvedValue({
        ...mockProfessor,
        id: 1,
      });
      prisma.demand.findMany.mockResolvedValue([
        createMockDemand({
          invitations: [
            {
              professorId: 1,
              fromName: 'L.E.I.',
              message: 'Convite',
              sentAt: new Date('2026-08-20'),
            },
          ],
          projects: [
            {
              id: 9,
              stage: EstagioProjeto.REGISTRADA,
              course,
              milestones: [
                {
                  step: EtapaProjeto.ENCERRAMENTO,
                  doneAt: new Date('2026-12-01'),
                },
              ],
            },
          ],
        }),
      ]);

      const [demand] = await service.getMenu('1');

      expect(demand).not.toHaveProperty('invitation');
    },
  );

  it('ordena o histórico da organização do mais recente ao mais antigo', () => {
    const project = (id: number, semester: string, createdAt: string) => ({
      id,
      title: `Projeto ${id}`,
      createdAt: new Date(createdAt),
      course: { semester, name: 'Extensão', professor: { name: 'Paola' } },
    });
    const { partner } = createMockDemand();

    const { history } = service.mapOrganization({
      ...partner,
      demands: [
        { projects: [project(1, '2025.2', '2025-08-01')] },
        {
          projects: [
            project(2, '2026.2', '2026-08-01'),
            project(3, '2026.1', '2026-03-01'),
          ],
        },
        { projects: [project(4, '2026.2', '2026-08-02')] },
      ],
    } as unknown as Parameters<DemandsService['mapOrganization']>[0]);

    expect(history.map((entry) => entry.title)).toEqual([
      'Projeto 4',
      'Projeto 2',
      'Projeto 3',
      'Projeto 1',
    ]);
  });

  it('mostra ao docente o que ajudaria, separado do recorte', async () => {
    prisma.professor.findUnique.mockResolvedValue(mockProfessor);
    prisma.demand.findUnique.mockResolvedValue(createMockDemand());

    const { demand } = await service.getDemand(1, '1');

    expect(demand.expectedOutcome).toBe('Protótipo');
    expect(demand.scopeNote).toBe('Nota de escopo');
  });

  it('mostra ao docente as perguntas da triagem, na ordem', async () => {
    const triageAnswers = [{ question: 'Quantas?', answer: 'Trinta.' }];
    prisma.professor.findUnique.mockResolvedValue(mockProfessor);
    prisma.demand.findUnique.mockResolvedValue(
      createMockDemand({ triageAnswers }),
    );

    const { demand } = await service.getDemand(1, '1');

    expect(demand.clarifications).toEqual(triageAnswers);
  });

  it('põe adoção e confirmação no histórico, sem o comentário', () => {
    const { partner } = createMockDemand();
    const closed = {
      title: 'Projeto',
      createdAt: new Date(),
      outcomeSummary: 'Em uso',
      outcomeAdoption: 'EM_USO',
      deliveryConfirmedAt: new Date(),
      deliveryComment: 'Só para a turma',
      course: { semester: '2026.2', name: 'Extensão', professor: null },
    };

    const { history } = service.mapOrganization({
      ...partner,
      demands: [{ projects: [closed] }],
    } as unknown as Parameters<DemandsService['mapOrganization']>[0]);

    expect(history).toEqual([
      {
        title: 'Projeto',
        semester: '2026.2',
        disciplineName: 'Extensão',
        teacherName: '',
        result: 'Em uso',
        outcomeAdoption: 'in_use',
        deliveryConfirmed: true,
      },
    ]);
  });

  it('não usa o combinado do painel como resultado no histórico', () => {
    const { partner } = createMockDemand();

    const { history } = service.mapOrganization({
      ...partner,
      demands: [
        {
          projects: [
            {
              id: 1,
              title: 'Projeto 1',
              createdAt: new Date('2026-08-01'),
              outcomeSummary: null,
              agreedDeliverable: 'Combinado só da turma e da organização',
              course: {
                semester: '2026.2',
                name: 'Extensão',
                professor: { name: 'Paola' },
              },
            },
          ],
        },
      ],
    } as unknown as Parameters<DemandsService['mapOrganization']>[0]);

    expect(history[0].result).toBe('');
  });

  describe('demanda com vários projetos', () => {
    const open = { step: EtapaProjeto.ENCERRAMENTO, doneAt: null };
    const closed = {
      step: EtapaProjeto.ENCERRAMENTO,
      doneAt: new Date('2026-12-01'),
    };
    const project = (
      id: number,
      professorId: number,
      milestone: typeof open | typeof closed,
      stage: EstagioProjeto = EstagioProjeto.REGISTRADA,
    ) => ({
      id,
      stage,
      course: { professorId, coTeachers: [] },
      milestones: [milestone],
    });

    beforeEach(() => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
    });

    it.each([
      [
        'a proposta em aberto, mesmo com outra mais nova desistida',
        [
          project(9, mockProfessor.id, open, EstagioProjeto.DESISTIDA),
          project(8, mockProfessor.id, open, EstagioProjeto.ENVIADA),
        ],
        { id: '8', stage: 'sent' },
        undefined,
      ],
      [
        'a aceita antes da enviada, mesmo mais antiga',
        [
          project(9, mockProfessor.id, open, EstagioProjeto.ENVIADA),
          project(8, mockProfessor.id, open, EstagioProjeto.EM_NEGOCIACAO),
        ],
        { id: '8', stage: 'negotiating' },
        '8',
      ],
      [
        'a registrada antes da enviada',
        [
          project(9, mockProfessor.id, open, EstagioProjeto.ENVIADA),
          project(8, mockProfessor.id, open, EstagioProjeto.REGISTRADA),
        ],
        { id: '8', stage: 'registered' },
        '8',
      ],
      [
        'a mais recente entre duas aceitas',
        [
          project(9, mockProfessor.id, open, EstagioProjeto.EM_NEGOCIACAO),
          project(8, mockProfessor.id, open, EstagioProjeto.REGISTRADA),
        ],
        { id: '9', stage: 'negotiating' },
        '9',
      ],
      [
        'a mais recente entre duas enviadas',
        [
          project(9, mockProfessor.id, open, EstagioProjeto.ENVIADA),
          project(8, mockProfessor.id, open, EstagioProjeto.ENVIADA),
        ],
        { id: '9', stage: 'sent' },
        undefined,
      ],
      [
        'a enviada antes de um projeto que já terminou',
        [
          project(9, mockProfessor.id, closed),
          project(8, mockProfessor.id, open, EstagioProjeto.ENVIADA),
        ],
        { id: '8', stage: 'sent' },
        '9',
      ],
      [
        'a última encerrada, quando só há encerradas',
        [
          project(9, mockProfessor.id, open, EstagioProjeto.RECUSADA),
          project(8, mockProfessor.id, open, EstagioProjeto.DESISTIDA),
        ],
        { id: '9', stage: 'refused' },
        undefined,
      ],
      [
        'o projeto em negociação',
        [project(9, mockProfessor.id, open, EstagioProjeto.EM_NEGOCIACAO)],
        { id: '9', stage: 'negotiating' },
        '9',
      ],
      [
        'nada, quando a proposta é de outro docente',
        [project(9, mockOtherProfessor.id, open, EstagioProjeto.ENVIADA)],
        undefined,
        undefined,
      ],
    ])(
      'mostra em myProposal %s',
      async (_, projects, myProposal, projectId) => {
        prisma.demand.findMany.mockResolvedValue([
          createMockDemand({ projects }),
        ]);

        const [demand] = await service.getMenu('1');

        expect(demand.myProposal).toEqual(myProposal);
        expect(demand.projectId).toBe(projectId);
        expect(demand.status).toBe('open');
      },
    );

    it('devolve o projectId do projeto mais recente do próprio docente', async () => {
      occupy(1);
      prisma.demand.findUnique.mockResolvedValue(
        createMockDemand({
          projects: [
            project(9, mockOtherProfessor.id, open),
            project(5, mockProfessor.id, closed),
            project(2, mockProfessor.id, closed),
          ],
        }),
      );

      const result = await service.getDemand(1, '1');

      expect(result.projectId).toBe('5');
      expect(result.demand.status).toBe('full');
    });
  });

  describe('getDemand', () => {
    it('deve retornar detalhes da demanda com a organização formatada', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      const demand = createMockDemand({ id: 1 });
      prisma.demand.findUnique.mockResolvedValue(demand);

      const result = await service.getDemand(1, '1');

      expect(result.demand.id).toBe('1');
      expect(result.organization.name).toBe('Hospital das Clínicas');
      expect(result.organization.location).toBe('Recife');
      expect(result.projectId).toBeUndefined();
    });

    it('deve incluir projectId se a demanda estiver associada a um projeto do professor', async () => {
      occupy(1);
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      const demandInProject = createMockDemand({
        id: 1,
        projects: [
          {
            id: 99,
            stage: EstagioProjeto.EM_NEGOCIACAO,
            course: { professorId: mockProfessor.id, coTeachers: [] },
            milestones: [],
          },
        ],
      });
      prisma.demand.findUnique.mockResolvedValue(demandInProject);

      const result = await service.getDemand(1, '1');

      expect(result.projectId).toBe('99');
      expect(result.demand.status).toBe('full');
    });

    it('deve abrir demanda em projeto de outro docente sem projectId', async () => {
      occupy(1);
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      prisma.demand.findUnique.mockResolvedValue(
        createMockDemand({
          watchers: [{ demandId: 1, professorId: mockProfessor.id }],
          projects: [
            {
              id: 99,
              stage: EstagioProjeto.EM_NEGOCIACAO,
              course: { professorId: mockOtherProfessor.id, coTeachers: [] },
              milestones: [],
            },
          ],
        }),
      );

      const result = await service.getDemand(1, '1');

      expect(result).not.toHaveProperty('projectId');
      expect(result.demand.status).toBe('full');
      expect(result.demand.watching).toBe(true);
    });

    it('deve buscar no histórico só demandas com projeto encerrado, inclusive as irmãs', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      prisma.demand.findUnique.mockResolvedValue(createMockDemand());

      await service.getDemand(1, '1');

      type FindArgs = {
        include: {
          partner: {
            include: {
              demands: {
                where: unknown;
                include: { projects: { where: unknown } };
              };
            };
          };
          projects: { orderBy: unknown };
        };
      };
      const [[{ include }]] = prisma.demand.findUnique.mock.calls as [
        [FindArgs],
      ];
      expect(include.partner.include.demands.where).toEqual({
        projects: { some: CLOSED_PROJECT },
      });
      expect(include.partner.include.demands.include.projects.where).toEqual(
        CLOSED_PROJECT,
      );
      expect(include.projects.orderBy).toEqual([
        { createdAt: 'desc' },
        { id: 'desc' },
      ]);
    });

    it('deve responder 404 para demanda não publicada', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      prisma.demand.findUnique.mockResolvedValue(
        createMockDemand({ stage: EtapaSubmissao.RASCUNHO }),
      );

      await expect(service.getDemand(1, '1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('deve lançar NotFoundException se a demanda não existir ou não estiver publicada', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      prisma.demand.findUnique.mockResolvedValue(null);

      await expect(service.getDemand(999, '1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('toggleWatch', () => {
    const projectOf = (professorId: number, coTeacherIds: number[] = []) => ({
      id: 99,
      stage: EstagioProjeto.EM_NEGOCIACAO,
      course: {
        professorId,
        coTeachers: coTeacherIds.map((id) => ({ professorId: id })),
      },
      milestones: [],
    });
    const otherCourseDemand = (overrides: Record<string, unknown> = {}) =>
      createMockDemand({
        projects: [projectOf(mockOtherProfessor.id)],
        ...overrides,
      });
    const refusal = new BadRequestException(
      'O aviso vale só para demandas sem lugar para mais turmas e em que você ainda não tem projeto.',
    );

    beforeEach(() => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
    });

    it('deve cadastrar watcher em demanda sem lugar', async () => {
      occupy(1);
      prisma.demand.findUnique
        .mockResolvedValueOnce(otherCourseDemand())
        .mockResolvedValueOnce(
          otherCourseDemand({
            watchers: [{ demandId: 1, professorId: mockProfessor.id }],
          }),
        );
      prisma.demandWatcher.findUnique.mockResolvedValue(null);

      const result = await service.toggleWatch(1, '1');

      expect(prisma.demandWatcher.createMany).toHaveBeenCalledWith({
        data: [{ demandId: 1, professorId: mockProfessor.id }],
        skipDuplicates: true,
      });
      expect(result.watching).toBe(true);
      expect(result.status).toBe('full');
    });

    it('deve remover watcher quando já estiver monitorando', async () => {
      prisma.demand.findUnique
        .mockResolvedValueOnce(otherCourseDemand())
        .mockResolvedValueOnce(otherCourseDemand({ watchers: [] }));
      prisma.demandWatcher.findUnique.mockResolvedValue({
        demandId: 1,
        professorId: mockProfessor.id,
      });

      const result = await service.toggleWatch(1, '1');

      expect(prisma.demandWatcher.deleteMany).toHaveBeenCalledWith({
        where: { demandId: 1, professorId: mockProfessor.id },
      });
      expect(result.watching).toBe(false);
    });

    it('deve recusar quem não tem perfil de docente', async () => {
      prisma.professor.findUnique.mockResolvedValue(null);

      await expect(service.toggleWatch(1, '999')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it.each([
      ['já livre no cardápio', null],
      ['em projeto do próprio docente', projectOf(mockProfessor.id)],
    ])('deve permitir desmarcar em demanda %s', async (_, project) => {
      prisma.demand.findUnique.mockResolvedValue(
        createMockDemand({ projects: project ? [project] : [] }),
      );
      prisma.demandWatcher.findUnique.mockResolvedValue({
        demandId: 1,
        professorId: mockProfessor.id,
      });

      const result = await service.toggleWatch(1, '1');

      expect(prisma.demandWatcher.deleteMany).toHaveBeenCalledWith({
        where: { demandId: 1, professorId: mockProfessor.id },
      });
      expect(prisma.demandWatcher.createMany).not.toHaveBeenCalled();
      expect(result.watching).toBe(false);
    });

    it.each([
      ['com lugar', [], null],
      ['em projeto do próprio docente', [1], projectOf(mockProfessor.id)],
      [
        'em projeto em que o docente é co-docente',
        [1],
        projectOf(mockOtherProfessor.id, [mockProfessor.id]),
      ],
    ])('deve recusar a marcação em demanda %s', async (_, taken, project) => {
      occupy(...taken);
      prisma.demandWatcher.findUnique.mockResolvedValue(null);
      prisma.demand.findUnique.mockResolvedValue(
        createMockDemand({ projects: project ? [project] : [] }),
      );

      await expect(service.toggleWatch(1, '1')).rejects.toThrow(refusal);
      expect(prisma.demandWatcher.createMany).not.toHaveBeenCalled();
    });
  });

  describe('askQuestion', () => {
    it('deve criar uma pergunta vinculada à demanda e ao professor', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      const demand = createMockDemand({ id: 1 });
      prisma.demand.findUnique
        .mockResolvedValueOnce(demand)
        .mockResolvedValueOnce({
          ...demand,
          questions: [
            {
              id: 101,
              demandId: 1,
              teacherId: mockProfessor.id,
              authorId: mockProfessor.userId,
              teacher: mockProfessor,
              text: 'Qual é o formato dos dados?',
              askedAt: new Date('2026-08-23T11:20:00Z'),
              answerText: null,
              answeredBy: null,
              answeredAt: null,
            },
          ],
        });

      prisma.demandQuestion.create.mockResolvedValue({});

      const result = await service.askQuestion(
        1,
        '1',
        'Qual é o formato dos dados?',
      );

      expect(prisma.demandQuestion.create).toHaveBeenCalledWith({
        data: {
          demandId: 1,
          teacherId: mockProfessor.id,
          authorId: mockProfessor.userId,
          text: 'Qual é o formato dos dados?',
          askedAt: expect.any(Date) as Date,
        },
      });
      expect(result.questions).toHaveLength(1);
      expect(result.questions[0].text).toBe('Qual é o formato dos dados?');
      expect(result.questions[0].teacherName).toBe('Paola Accioly');
      expect(result.questions[0].mine).toBe(true);
    });

    it('mostra dia e hora da conversa no horário de Recife', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      const demand = createMockDemand({
        publishedAt: new Date('2026-12-29T00:30:00Z'),
        questions: [
          {
            id: 101,
            text: 'Dúvida',
            askedAt: new Date('2026-12-28T03:30:00Z'),
            answerText: 'Resposta',
            answeredAt: new Date('2026-12-29T00:30:00Z'),
          },
        ],
      });
      prisma.demand.findUnique.mockResolvedValue(demand);

      expect(await service.askQuestion(1, '1', 'Dúvida')).toMatchObject({
        publishedAt: '2026-12-28',
        questions: [
          {
            askedAt: '2026-12-28',
            askedTime: '00:30',
            replies: [{ at: '2026-12-28', time: '21:30' }],
          },
        ],
      });
    });

    it('deve lançar BadRequestException se a pergunta for vazia', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      await expect(service.askQuestion(1, '1', '   ')).rejects.toThrow(
        new BadRequestException('Escreva a pergunta.'),
      );
    });

    it('deve lançar BadRequestException se a pergunta passar de 500 caracteres', async () => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      const longQuestion = 'a'.repeat(501);

      await expect(service.askQuestion(1, '1', longQuestion)).rejects.toThrow(
        new BadRequestException(
          'A pergunta passa de 500 caracteres. Tente ser mais direto.',
        ),
      );
    });

    it('deve recusar a pergunta quando a organização não tem lugar', async () => {
      occupy(1);
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);

      prisma.demand.findUnique.mockResolvedValue(createMockDemand());

      await expect(
        service.askQuestion(1, '1', 'Qual a tecnologia preferida?'),
      ).rejects.toThrow(
        new BadRequestException(
          'A organização já está com todas as turmas que pode receber. Se você tem projeto com ela, fale pelo contato do projeto.',
        ),
      );
    });
  });

  it('mostra ao docente a versão técnica da resposta', async () => {
    prisma.professor.findUnique.mockResolvedValue(mockProfessor);
    prisma.demand.findMany.mockResolvedValue([
      createMockDemand({
        questions: [
          {
            id: 4,
            teacherId: mockProfessor.id,
            text: 'Há internet?',
            askedAt: new Date('2026-08-19T10:00:00Z'),
            answerText: 'Só no celular.',
            technicalText: 'Conexão apenas por rede móvel.',
          },
        ],
      }),
    ]);

    const [demand] = await service.getMenu('1');

    expect(demand.questions[0].replies[0]).toMatchObject({
      text: 'Só no celular.',
      technicalText: 'Conexão apenas por rede móvel.',
    });
  });

  describe('match', () => {
    const match = (
      courseId: number,
      strength: ForcaMatch,
      { professorId = mockProfessor.id, isCurrent = true } = {},
    ) => ({
      courseId,
      strength,
      reason: `Motivo ${courseId}`,
      course: { professorId, coTeachers: [], calendar: { isCurrent } },
    });
    const menu = async (demands: ReturnType<typeof createMockDemand>[]) => {
      prisma.professor.findUnique.mockResolvedValue(mockProfessor);
      prisma.demand.findMany.mockResolvedValue(demands);
      return service.getMenu('1');
    };

    it('devolve a melhor turma atual do próprio docente', async () => {
      const [demand] = await menu([
        createMockDemand({
          matches: [
            match(1, ForcaMatch.FRACA),
            match(2, ForcaMatch.BOA),
            match(3, ForcaMatch.FORTE, { isCurrent: false }),
            match(4, ForcaMatch.FORTE, { professorId: 99 }),
          ],
        }),
      ]);

      expect(demand.match).toEqual({
        disciplineId: '2',
        strength: 'good',
        reason: 'Motivo 2',
      });
    });

    it('ignora o match cuja turma foi apagada durante a leitura', async () => {
      const [demand] = await menu([
        createMockDemand({
          matches: [
            { ...match(1, ForcaMatch.FORTE), course: null },
            match(2, ForcaMatch.BOA),
          ],
        }),
      ]);

      expect(demand.match?.disciplineId).toBe('2');
    });

    it('ordena forte, bom, sem cálculo e fraco, mantendo a ordem do banco no empate', async () => {
      const demand = (id: number, strength?: ForcaMatch) =>
        createMockDemand({
          id,
          matches: strength ? [match(1, strength)] : [],
        });

      const result = await menu([
        demand(1, ForcaMatch.FRACA),
        demand(2),
        demand(3, ForcaMatch.BOA),
        demand(4, ForcaMatch.FORTE),
        demand(5),
      ]);

      expect(result.map(({ id }) => id)).toEqual(['4', '3', '2', '5', '1']);
    });

    const invitation = (id: number, automatic: boolean) => ({
      id,
      professorId: mockProfessor.id,
      fromName: automatic ? 'Indicação automática' : 'Ana, L.E.I.',
      message: `Mensagem ${id}`,
      sentAt: new Date('2026-08-19T10:00:00Z'),
      automatic,
    });

    it('esconde a indicação automática que já não vale', async () => {
      const [demand] = await menu([
        createMockDemand({ invitations: [invitation(7, true)] }),
      ]);

      expect(demand.invitation).toBeUndefined();
    });

    it('mostra a automática que vale, com a frase do match de hoje', async () => {
      prisma.demandInvitation.findMany.mockResolvedValue([{ id: 7 }]);

      const [demand] = await menu([
        createMockDemand({
          invitations: [invitation(7, true)],
          matches: [match(1, ForcaMatch.FORTE)],
        }),
      ]);

      expect(demand.invitation).toMatchObject({
        automatic: true,
        message: 'Motivo 1',
      });
    });

    it('prefere a indicação do L.E.I. à automática', async () => {
      prisma.demandInvitation.findMany.mockResolvedValue([{ id: 7 }]);

      const [demand] = await menu([
        createMockDemand({
          invitations: [invitation(7, true), invitation(8, false)],
        }),
      ]);

      expect(demand.invitation).toMatchObject({ message: 'Mensagem 8' });
      expect(demand.invitation).not.toHaveProperty('automatic');
    });
  });
});
