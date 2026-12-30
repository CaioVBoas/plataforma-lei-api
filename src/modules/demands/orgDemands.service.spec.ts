import { fakeNotices } from '../notices/notices.fake-spec';
import { Notices } from '../notices/notices.service';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaSubmissao,
  EtapaProjeto,
  NivelCurso,
  ViabilidadeEscopo,
  TipoParceiro,
  TipoRevisao,
} from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { PrismaService } from '../../database/prisma.service';
import { TechnicalTextQueue } from '../technicalText/technicalTextQueue.service';
import { TriageQueue } from '../triage/triageQueue.service';
import { CONSENT_VERSION } from './consent';
import { OrgDemandsService } from './orgDemands.service';

const notices = fakeNotices();

describe('OrgDemandsService', () => {
  let service: OrgDemandsService;

  const mockPartner = {
    id: 1,
    userId: 10,
    name: 'Hospital das Clínicas',
    type: TipoParceiro.ORGAO_PUBLICO,
    focalName: 'Renata Vasconcelos',
    logo: 'data:image/png;base64,abc',
  };

  const prismaMock = {
    partner: {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    demand: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    demandQuestion: {
      findFirst: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    demandSkill: {
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    skill: {
      upsert: jest.fn(),
    },
    reference: {
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    triageAnswer: {
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };

  const queue = { enqueue: jest.fn(), wake: jest.fn() };
  const technicalTexts = { answerSaved: jest.fn(), wake: jest.fn() };

  /** Lotação da organização: quantas turmas em cada demanda. */
  const occupy = (
    classLimit: number | null,
    projectsByDemand: Record<number, number> = {},
  ) =>
    prismaMock.partner.findUniqueOrThrow.mockResolvedValue({
      classLimit,
      demands: [1, 2, 3, 4, 5, 20].map((id) => ({
        id,
        _count: { projects: projectsByDemand[id] ?? 0 },
      })),
    });

  beforeEach(async () => {
    jest.resetAllMocks();
    occupy(null);
    prismaMock.$queryRaw.mockResolvedValue([{ email: 'renata@hc.br' }]);
    prismaMock.$transaction.mockImplementation(
      (write: (tx: typeof prismaMock) => unknown) => write(prismaMock),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrgDemandsService,
        { provide: Notices, useValue: notices },
        { provide: PrismaService, useValue: prismaMock },
        { provide: TriageQueue, useValue: queue },
        { provide: TechnicalTextQueue, useValue: technicalTexts },
      ],
    }).compile();

    service = module.get<OrgDemandsService>(OrgDemandsService);
  });

  describe('getPartner', () => {
    it('deve retornar o parceiro se existir', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);

      const result = await service.getPartner(10);
      expect(result).toEqual(mockPartner);
      expect(prismaMock.partner.findUnique).toHaveBeenCalledWith({
        where: { userId: 10 },
      });
    });

    it('deve lançar UnauthorizedException para userId inválido', async () => {
      await expect(service.getPartner('invalido')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('deve lançar ForbiddenException se parceiro não for encontrado', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(null);

      await expect(service.getPartner(999)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('listDemands', () => {
    it('deve listar demandas mapeadas para OrgDemandSummary ordenadas por data decrescente', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);

      const mockDemands = [
        {
          id: 1,
          partnerId: 1,
          title: 'Demanda 1',
          problem: 'Problema 1',
          stage: EtapaSubmissao.RASCUNHO,
          updatedAt: new Date('2026-09-01T10:00:00Z'),
          questions: [],
          skills: [],
          references: [],
          projects: [],
        },
        {
          id: 2,
          partnerId: 1,
          title: 'Demanda 2',
          problem: 'Problema 2',
          stage: EtapaSubmissao.EM_TRIAGEM,
          updatedAt: new Date('2026-09-02T10:00:00Z'),
          submittedAt: new Date('2026-09-03T10:00:00Z'),
          questions: [],
          skills: [],
          references: [],
          projects: [],
        },
        {
          id: 3,
          partnerId: 1,
          title: 'Demanda 3',
          problem: 'Problema 3',
          stage: EtapaSubmissao.AJUSTE_PEDIDO,
          reviewNote: 'Ajustar escopo',
          reviewedBy: 'Comitê LEI',
          reviewedAt: new Date('2026-09-04T10:00:00Z'),
          updatedAt: new Date('2026-09-04T10:00:00Z'),
          questions: [],
          skills: [],
          references: [],
          projects: [],
        },
        {
          id: 4,
          partnerId: 1,
          title: 'Demanda 4',
          problem: 'Problema 4',
          stage: EtapaSubmissao.PUBLICADA,
          publishedAt: new Date('2026-09-05T10:00:00Z'),
          updatedAt: new Date('2026-09-05T10:00:00Z'),
          questions: [{ id: 101, answerText: null }],
          skills: [],
          references: [],
          projects: [],
        },
        {
          id: 5,
          partnerId: 1,
          title: 'Demanda 5',
          problem: 'Problema 5',
          stage: EtapaSubmissao.PUBLICADA,
          publishedAt: new Date('2026-09-06T10:00:00Z'),
          updatedAt: new Date('2026-09-06T10:00:00Z'),
          questions: [],
          skills: [],
          references: [],
          projects: [
            {
              id: 201,
              demandId: 5,
              stage: EstagioProjeto.REGISTRADA,
              createdAt: new Date('2026-09-05'),
              milestones: [
                {
                  step: EtapaProjeto.ENCERRAMENTO,
                  dueAt: new Date('2026-12-01'),
                  doneAt: new Date('2026-12-01'),
                },
              ],
            },
          ],
        },
      ];

      prismaMock.demand.findMany.mockResolvedValue(mockDemands);

      const result = await service.listDemands('10');

      expect(result).toHaveLength(5);
      // Demanda 5 voltou ao cardápio: o projeto dela encerrou
      expect(result[0].id).toBe('5');
      expect(result[0].stage).toBe('open');
      expect(result[0].projectIds).toEqual(['201']);
      expect(result[0].projects.map((p) => p.id)).toEqual(['201']);

      // Demanda 4 tem pergunta não respondida
      const d4 = result.find((d) => d.id === '4');
      expect(d4?.stage).toBe('open');
      expect(d4?.unanswered).toBe(1);

      // Demanda 3 tem review de ajuste
      const d3 = result.find((d) => d.id === '3');
      expect(d3?.stage).toBe('needs-changes');
      expect(d3?.review?.note).toBe('Ajustar escopo');

      // Demanda 2 está em triagem
      const d2 = result.find((d) => d.id === '2');
      expect(d2?.stage).toBe('in-review');

      // Só o que está publicado aparece no cardápio
      expect(result.filter((d) => d.onMenu).map((d) => d.id)).toEqual([
        '5',
        '4',
      ]);

      expect(result.find((d) => d.id === '1')).toHaveProperty(
        'onMenu',
        undefined,
      );

      // Demanda 1 está em rascunho
      const d1 = result.find((d) => d.id === '1');
      expect(d1?.stage).toBe('draft');
    });
  });

  it('pede as etapas dos projetos na ordem em que foram criadas', async () => {
    prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    prismaMock.demand.findMany.mockResolvedValue([]);

    await service.listDemands('10');

    expect(prismaMock.demand.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          projects: expect.objectContaining({
            include: expect.objectContaining({
              milestones: { orderBy: { id: 'asc' } },
            }) as Record<string, unknown>,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }) as Record<string, unknown>,
        }) as Record<string, unknown>,
      }),
    );
  });

  it('pede os projetos do detalhe do mais recente ao mais antigo', async () => {
    prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    prismaMock.demand.findFirst.mockResolvedValue(null);

    await expect(service.getDemand('10', '1')).rejects.toThrow(
      NotFoundException,
    );

    type FindArgs = { include: { projects: { orderBy: unknown } } };
    const [[{ include }]] = prismaMock.demand.findFirst.mock.calls as [
      [FindArgs],
    ];
    expect(include.projects.orderBy).toEqual([
      { createdAt: 'desc' },
      { id: 'desc' },
    ]);
  });

  describe('listQuestionDemands', () => {
    it('deve listar demandas com perguntas ordenando as não respondidas primeiro', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);

      const d1 = {
        id: 1,
        partnerId: 1,
        partner: mockPartner,
        projects: [],
        title: 'Demanda Respondida',
        problem: 'Problema',
        description: 'Desc',
        affectedAudience: 'Público',
        level: NivelCurso.INTERMEDIARIO,
        scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: new Date('2026-09-01'),
        createdAt: new Date('2026-09-01'),
        skills: [],
        references: [],
        questions: [
          {
            id: 1,
            text: 'Dúvida 1',
            askedAt: new Date('2026-09-01T10:00:00Z'),
            answerText: 'Resposta 1',
            answeredAt: new Date('2026-09-01T11:00:00Z'),
            answeredBy: 'Renata',
            teacher: { name: 'Prof 1' },
          },
        ],
      };

      const d2 = {
        id: 2,
        partnerId: 1,
        partner: mockPartner,
        projects: [],
        title: 'Demanda Esperando',
        problem: 'Problema',
        description: 'Desc',
        affectedAudience: 'Público',
        level: NivelCurso.INTERMEDIARIO,
        scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: new Date('2026-09-02'),
        createdAt: new Date('2026-09-02'),
        skills: [],
        references: [],
        questions: [
          {
            id: 2,
            text: 'Dúvida 2',
            askedAt: new Date('2026-09-02T10:00:00Z'),
            answerText: null,
            answeredAt: null,
            answeredBy: null,
            teacher: { name: 'Prof 2' },
          },
        ],
      };

      prismaMock.demand.findMany.mockResolvedValue([d1, d2]);

      const result = await service.listQuestionDemands('10');
      expect(result).toHaveLength(2);
      expect(result[0].id).toBe('2'); // Esperando primeiro
      expect(result[1].id).toBe('1');
    });
  });

  describe('getDemand', () => {
    it('deve retornar detalhe de submission para demanda em rascunho', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);

      prismaMock.demand.findFirst.mockResolvedValue({
        id: 10,
        partnerId: 1,
        partner: mockPartner,
        title: 'Rascunho de Demanda',
        problem: 'Problema',
        description: 'Descrição',
        affectedAudience: 'Comunidade',
        expectedOutcome: 'Resultado',
        stage: EtapaSubmissao.RASCUNHO,
        updatedAt: new Date('2026-09-01T10:00:00Z'),
        skills: [],
        references: [],
        questions: [],
      });

      const result = await service.getDemand('10', '10');
      expect(result.kind).toBe('submission');
      expect(result.stage).toBe('draft');
      if (result.kind === 'submission') {
        expect(result.submission.title).toBe('Rascunho de Demanda');
        expect(result.submission.organization.name).toBe(
          'Hospital das Clínicas',
        );
      }
    });

    it('deve retornar detalhe publicado com projeto para demanda publicada', async () => {
      occupy(1, { 20: 1 });
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);

      prismaMock.demand.findFirst.mockResolvedValue({
        id: 20,
        partnerId: 1,
        partner: mockPartner,
        title: 'Demanda Publicada',
        problem: 'Problema',
        description: 'Descrição',
        affectedAudience: 'Comunidade',
        level: NivelCurso.AVANCADO,
        scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: new Date('2026-09-01T10:00:00Z'),
        updatedAt: new Date('2026-09-01T10:00:00Z'),
        skills: [],
        references: [],
        questions: [],
        projects: [
          {
            id: 5,
            demandId: 20,
            stage: EstagioProjeto.EM_NEGOCIACAO,
            createdAt: new Date('2026-09-05'),
            title: 'Projeto A',
            teams: 2,
            course: {
              name: 'Engenharia de Software',
              semester: '2026.2',
              professor: { name: 'Prof. Carlos' },
            },
            milestones: [
              {
                step: EtapaProjeto.KICKOFF,
                dueAt: new Date('2026-09-10'),
                doneAt: new Date('2026-09-09'),
              },
            ],
          },
          ...[
            EstagioProjeto.ENVIADA,
            EstagioProjeto.RECUSADA,
            EstagioProjeto.DESISTIDA,
          ].map((stage, index) => ({
            id: 6 + index,
            demandId: 20,
            stage,
            message: 'Temos experiência com saúde.',
            title: 'Demanda Publicada',
            teams: 1,
            createdAt: new Date('2026-09-05T10:00:00Z'),
            course: {
              name: 'Banco de Dados',
              semester: '2026.2',
              professor: {
                name: 'Prof. Ana',
                phone: '81 9999',
                department: 'CIn',
              },
            },
            milestones: [],
          })),
        ],
      });

      const result = await service.getDemand('10', '20');
      expect(result.kind).toBe('published');
      expect(result.stage).toBe('in-project');
      if (result.kind === 'published') {
        expect(result.projects).toHaveLength(1);
        expect(result.projects[0].title).toBe('Projeto A');
        expect(result.projects[0].teacherName).toBe('Prof. Carlos');
        expect(result.projects[0].stage).toBe('negotiating');
        expect(result.onMenu).toBe(false);
        expect(result.demand.status).toBe('full');
        // Sem telefone, departamento nem e-mail: o contato vem depois do aceite.
        expect(result.proposals).toEqual([
          {
            id: '6',
            demandId: '20',
            teacherName: 'Prof. Ana',
            disciplineName: 'Banco de Dados',
            semester: '2026.2',
            teams: 1,
            message: 'Temos experiência com saúde.',
            createdAt: '2026-09-05',
            slotsLeft: 0,
          },
        ]);
      }
    });

    it('mostra instantes no horário de Recife e prazos no próprio dia', async () => {
      occupy(null);
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      // 21h30 e 00h30 de 28/12 em Recife.
      const evening = new Date('2026-12-29T00:30:00Z');
      const earlyMorning = new Date('2026-12-28T03:30:00Z');
      prismaMock.demand.findFirst.mockResolvedValue({
        id: 20,
        partner: mockPartner,
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: evening,
        questions: [
          {
            id: 1,
            text: 'Dúvida',
            askedAt: earlyMorning,
            answerText: 'Resposta',
            answeredAt: evening,
          },
        ],
        projects: [
          {
            id: 5,
            stage: EstagioProjeto.EM_NEGOCIACAO,
            createdAt: evening,
            milestones: [
              {
                step: EtapaProjeto.KICKOFF,
                dueAt: new Date('2026-12-28T00:00:00Z'),
                doneAt: evening,
              },
            ],
          },
        ],
      });

      const result = await service.getDemand('10', '20');

      expect(result).toMatchObject({
        demand: {
          publishedAt: '2026-12-28',
          questions: [
            {
              askedAt: '2026-12-28',
              askedTime: '00:30',
              replies: [{ at: '2026-12-28', time: '21:30' }],
            },
          ],
        },
        projects: [
          {
            createdAt: '2026-12-28',
            milestones: [{ dueAt: '2026-12-28', doneAt: '2026-12-28' }],
          },
        ],
      });
    });

    it('deve lançar NotFoundException se demanda não existir', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue(null);

      await expect(service.getDemand('10', '999')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  const answers = {
    description: 'Os pacientes esperam meses. Ninguém avisa.',
    affectedPublic: 'Pacientes do interior',
    expectedOutcome: 'Um aviso na véspera',
    offers: ['Conversa com a equipe'],
  };

  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: 100,
    partnerId: 1,
    title: '',
    problem: '',
    description: answers.description,
    affectedAudience: answers.affectedPublic,
    expectedOutcome: answers.expectedOutcome,
    offers: answers.offers,
    constraints: [],
    meetingCadence: null,
    stage: EtapaSubmissao.RASCUNHO,
    reviewNote: null,
    reviewKind: null,
    updatedAt: new Date('2026-09-01'),
    skills: [],
    references: [],
    ...overrides,
  });

  type Write = { data: Record<string, unknown> };
  const writes = () =>
    (prismaMock.demand.update.mock.calls as [Write][]).map(
      ([call]) => call.data,
    );

  const givenDemand = (overrides: Record<string, unknown> = {}) => {
    const demand = stored(overrides);
    prismaMock.demand.findFirst.mockResolvedValue(demand);
    prismaMock.demand.findUniqueOrThrow.mockResolvedValue(demand);
    prismaMock.demand.update.mockResolvedValue(demand);
    return demand;
  };

  describe('saveDraft', () => {
    beforeEach(() => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    });

    it('cria rascunho só com o que acontece hoje, sem título', async () => {
      prismaMock.demand.create.mockResolvedValue({ id: 100 });
      prismaMock.demand.findUniqueOrThrow.mockResolvedValue(stored());

      const result = await service.saveDraft('10', {
        draft: { description: '  Falta controle  ' },
      });

      expect(result.title).toBe('');
      const [[{ data }]] = prismaMock.demand.create.mock.calls as [[Write]];
      expect(data).toMatchObject({
        title: '',
        problem: '',
        description: 'Falta controle',
        affectedAudience: '',
        stage: EtapaSubmissao.RASCUNHO,
      });
    });

    it('não apaga o que o formulário não mandou', async () => {
      givenDemand({ title: 'Antiga', meetingCadence: 'Semanal' });

      await service.saveDraft('10', { id: '100', draft: answers });

      const [data] = writes();
      for (const field of [
        'title',
        'problem',
        'constraints',
        'meetingCadence',
      ]) {
        expect(data[field]).toBeUndefined();
      }
      expect(prismaMock.demandSkill.deleteMany).not.toHaveBeenCalled();
      expect(prismaMock.reference.deleteMany).not.toHaveBeenCalled();
    });

    it('exige o que acontece hoje', async () => {
      await expect(
        service.saveDraft('10', { draft: { affectedPublic: 'Alguém' } }),
      ).rejects.toThrow('Escreva o que acontece hoje antes de guardar.');
      expect(prismaMock.demand.create).not.toHaveBeenCalled();
    });

    it.each([
      ['texto', { description: 'a'.repeat(2001) }],
      ['item oferecido', { ...answers, offers: ['a'.repeat(201)] }],
      ['lista de ofertas', { ...answers, offers: Array(7).fill('a') }],
    ])('recusa %s acima do limite', async (_, draft) => {
      await expect(service.saveDraft('10', { draft })).rejects.toThrow(
        BadRequestException,
      );
    });

    it.each([EtapaSubmissao.EM_TRIAGEM, EtapaSubmissao.PUBLICADA])(
      'não muda demanda %s',
      async (stage) => {
        givenDemand({ stage });

        await expect(
          service.saveDraft('10', { id: '100', draft: answers }),
        ).rejects.toThrow(BadRequestException);
        expect(prismaMock.demand.update).not.toHaveBeenCalled();
      },
    );

    it('trata demanda de outra organização como inexistente', async () => {
      prismaMock.demand.findFirst.mockResolvedValue(null);

      await expect(
        service.saveDraft('10', { id: '100', draft: answers }),
      ).rejects.toThrow(NotFoundException);
      expect(prismaMock.demand.findFirst).toHaveBeenCalledWith({
        where: { id: 100, partnerId: 1 },
      });
    });
  });

  describe('consentimento', () => {
    beforeEach(() => {
      occupy(3);
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    });

    const consent = {
      submittedAt: expect.any(Date) as Date,
      consentAt: expect.any(Date) as Date,
      consentVersion: CONSENT_VERSION,
    };

    it('fica gravado no envio', async () => {
      givenDemand();

      await service.submitForReview('10', {
        id: '100',
        draft: answers,
        consent: true,
      });

      expect(writes()).toContainEqual(consent);
    });

    it('fica gravado na resposta à triagem', async () => {
      givenDemand({
        stage: EtapaSubmissao.AJUSTE_PEDIDO,
        reviewNote: 'Quantas?',
      });

      await service.answerTriage('10', '100', 'Trinta.');

      expect(writes()).toContainEqual(consent);
    });

    it('não é gravado ao guardar rascunho', async () => {
      givenDemand();

      await service.saveDraft('10', { id: '100', draft: answers });

      expect(writes()[0]).not.toHaveProperty('consentAt');
    });
  });

  describe('submitForReview', () => {
    beforeEach(() => {
      occupy(3);
      prismaMock.partner.findUnique.mockResolvedValue({
        ...mockPartner,
        meetingCadence: 'Quinzenal',
      });
    });

    it('refaz o que o formulário não mostra, mesmo em demanda antiga', async () => {
      givenDemand({
        title: 'Antiga',
        problem: 'Frase antiga',
        constraints: ['confidential'],
        meetingCadence: 'Semanal',
      });

      await service.submitForReview('10', {
        id: '100',
        draft: answers,
        consent: true,
      });

      expect(writes().at(-1)).toMatchObject({
        title: 'Os pacientes esperam meses. Ninguém avisa.',
        problem: 'Os pacientes esperam meses.',
        constraints: [],
        meetingCadence: 'Quinzenal',
        stage: EtapaSubmissao.EM_TRIAGEM,
        reviewNote: null,
        reviewKind: null,
      });
      expect(queue.enqueue).toHaveBeenCalledWith(prismaMock, 100);
      expect(queue.wake).toHaveBeenCalled();
      expect(prismaMock.demandSkill.deleteMany).toHaveBeenCalledWith({
        where: { demandId: 100 },
      });
      expect(prismaMock.reference.deleteMany).not.toHaveBeenCalled();
    });

    it('mantém a cadência da demanda quando o perfil não tem', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      givenDemand({ meetingCadence: 'Semanal, terças' });

      await service.submitForReview('10', {
        id: '100',
        draft: answers,
        consent: true,
      });

      expect(writes().at(-1)).toMatchObject({
        meetingCadence: 'Semanal, terças',
      });
    });

    it('recusa sem limite de turmas, pelo valor lido depois da trava', async () => {
      occupy(null);
      prismaMock.partner.findUnique.mockResolvedValue({
        ...mockPartner,
        classLimit: 3,
      });
      givenDemand();

      await expect(
        service.submitForReview('10', {
          id: '100',
          draft: answers,
          consent: true,
        }),
      ).rejects.toThrow(
        new BusinessRuleException(
          'Definam com quantas turmas querem trabalhar ao mesmo tempo antes de enviar a demanda.',
        ),
      );
      expect(queue.enqueue).not.toHaveBeenCalled();
      expect(queue.wake).not.toHaveBeenCalled();
    });

    it('diz quais perguntas faltam', async () => {
      givenDemand({ affectedAudience: '', offers: [] });

      await expect(
        service.submitForReview('10', {
          id: '100',
          draft: {},
          consent: true,
        }),
      ).rejects.toThrow(
        'Falta preencher: Quem sofre com isso?, O que vocês podem oferecer à turma?.',
      );
    });

    it('no envio repetido de uma demanda nova, devolve a que já existe', async () => {
      prismaMock.demand.findFirst.mockResolvedValue({ id: 100 });
      prismaMock.demand.findUniqueOrThrow.mockResolvedValue(
        stored({ stage: EtapaSubmissao.PUBLICADA }),
      );

      const result = await service.submitForReview('10', {
        draft: answers,
        consent: true,
      });

      expect(result.id).toBe('100');
      expect(prismaMock.demand.create).not.toHaveBeenCalled();
    });
  });

  it('mostra à organização as perguntas da triagem já respondidas', async () => {
    const clarifications = [{ question: 'Quantas?', answer: 'Trinta.' }];
    prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    givenDemand({ triageAnswers: clarifications });

    const detail = await service.getDemand('10', '100');

    expect(detail).toMatchObject({ submission: { clarifications } });
    expect(prismaMock.demand.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          triageAnswers: {
            where: { answer: { not: null } },
            select: { question: true, answer: true },
            orderBy: { id: 'asc' },
          },
        }) as Record<string, unknown>,
      }),
    );
  });

  it('mostra as respostas e o que ajudaria na demanda publicada', async () => {
    const clarifications = [{ question: 'Quantas?', answer: 'Trinta.' }];
    prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    givenDemand({
      stage: EtapaSubmissao.PUBLICADA,
      partner: mockPartner,
      createdAt: new Date('2026-09-01'),
      projects: [],
      scopeNote: 'Só o aviso por mensagem',
      triageAnswers: clarifications,
    });

    const detail = await service.getDemand('10', '100');

    expect(detail).toMatchObject({
      kind: 'published',
      demand: {
        clarifications,
        scopeNote: 'Só o aviso por mensagem',
        expectedOutcome: answers.expectedOutcome,
      },
    });
  });

  it.each([
    [TipoRevisao.BARRADA, 'blocked'],
    [TipoRevisao.PERGUNTA, 'question'],
    [null, 'question'],
  ])('diz por que a demanda voltou (%s)', async (reviewKind, kind) => {
    prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    givenDemand({
      stage: EtapaSubmissao.AJUSTE_PEDIDO,
      reviewNote: 'Motivo',
      reviewKind,
    });

    const detail = await service.getDemand('10', '100');

    expect(detail).toMatchObject({ submission: { review: { kind } } });
  });

  it('data o ajuste pedido pelo dia de Recife', async () => {
    prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    givenDemand({
      stage: EtapaSubmissao.AJUSTE_PEDIDO,
      reviewNote: 'Motivo',
      reviewedAt: new Date('2026-12-29T00:30:00Z'),
    });

    const detail = await service.getDemand('10', '100');

    expect(detail).toMatchObject({
      submission: { review: { at: '2026-12-28' } },
    });
  });

  describe('answerTriage', () => {
    const returned = {
      stage: EtapaSubmissao.AJUSTE_PEDIDO,
      reviewNote: 'Quantas pessoas são?',
    };

    beforeEach(() => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
    });

    it.each([TipoRevisao.PERGUNTA, null])(
      'guarda pergunta e resposta (tipo %s) sem mexer no texto, e reenvia',
      async (reviewKind) => {
        givenDemand({ ...returned, reviewKind });

        await service.answerTriage('10', '100', '  Umas trinta.  ');

        expect(prismaMock.triageAnswer.create).toHaveBeenCalledWith({
          data: {
            demandId: 100,
            question: 'Quantas pessoas são?',
            answer: 'Umas trinta.',
            answeredAt: expect.any(Date) as Date,
          },
        });
        for (const data of writes()) {
          expect(data).not.toHaveProperty('description');
        }
        expect(writes().at(-1)).toMatchObject({
          stage: EtapaSubmissao.EM_TRIAGEM,
        });
        expect(queue.enqueue).toHaveBeenCalledWith(prismaMock, 100);
      },
    );

    it('responde a pergunta que a triagem gravou, sem o exemplo', async () => {
      givenDemand({ ...returned, reviewNote: 'Quantas? Exemplo: dez.' });
      prismaMock.triageAnswer.findFirst.mockResolvedValue({ id: 5 });

      await service.answerTriage('10', '100', 'Trinta.');

      expect(prismaMock.triageAnswer.update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: { answer: 'Trinta.', answeredAt: expect.any(Date) as Date },
      });
      expect(prismaMock.triageAnswer.create).not.toHaveBeenCalled();
    });

    it.each([
      ['barrada', { ...returned, reviewKind: TipoRevisao.BARRADA }],
      ['já respondida', { stage: EtapaSubmissao.PUBLICADA }],
      ['em rascunho', {}],
    ])('recusa demanda %s', async (_, demand) => {
      givenDemand(demand);

      await expect(service.answerTriage('10', '100', 'x')).rejects.toThrow(
        'Não há pergunta esperando resposta.',
      );
      expect(prismaMock.triageAnswer.create).not.toHaveBeenCalled();
    });

    it('recusa resposta em branco', async () => {
      await expect(service.answerTriage('10', '100', '   ')).rejects.toThrow(
        'Escreva a resposta.',
      );
    });

    it('trata demanda de outra organização como inexistente', async () => {
      prismaMock.demand.findFirst.mockResolvedValue(null);

      await expect(service.answerTriage('10', '100', 'x')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('deleteDraft', () => {
    it('deve excluir rascunho com sucesso', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue({
        id: 50,
        stage: EtapaSubmissao.RASCUNHO,
      });
      prismaMock.demand.delete.mockResolvedValue({ id: 50 });

      const result = await service.deleteDraft('10', '50');
      expect(result).toEqual({ id: '50' });
      expect(prismaMock.demand.delete).toHaveBeenCalledWith({
        where: { id: 50 },
      });
    });

    it('deve rejeitar exclusão se não for RASCUNHO', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue({
        id: 50,
        stage: EtapaSubmissao.EM_TRIAGEM,
      });

      await expect(service.deleteDraft('10', '50')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('deve lançar NotFoundException se demanda não existir', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue(null);

      await expect(service.deleteDraft('10', '99')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('demanda publicada com projeto encerrado', () => {
    beforeEach(() => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue({
        id: 1,
        partnerId: 1,
        stage: EtapaSubmissao.PUBLICADA,
        projects: [
          {
            id: 100,
            stage: EstagioProjeto.REGISTRADA,
            milestones: [
              { step: EtapaProjeto.ENCERRAMENTO, doneAt: new Date() },
            ],
          },
        ],
      });
    });

    it('não pode ser excluída, porque o histórico depende dela', async () => {
      await expect(service.deleteDraft('10', '1')).rejects.toThrow(
        BadRequestException,
      );
      expect(prismaMock.demand.delete).not.toHaveBeenCalled();
    });

    it('volta a receber resposta às perguntas', async () => {
      prismaMock.demandQuestion.findFirst.mockResolvedValue(null);

      await expect(
        service.answerQuestion('10', '1', '10', 'Resposta'),
      ).rejects.toThrow(new NotFoundException('Pergunta não encontrada.'));
    });
  });

  describe('answerQuestion', () => {
    it('deve responder pergunta e retornar a demanda atualizada', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue({
        id: 1,
        partnerId: 1,
        projects: [],
      });
      prismaMock.demandQuestion.findFirst.mockResolvedValue({
        id: 10,
        demandId: 1,
      });
      prismaMock.demandQuestion.updateMany.mockResolvedValue({ count: 1 });

      const updatedDemand = {
        id: 1,
        partnerId: 1,
        partner: mockPartner,
        projects: [],
        title: 'Demanda com Pergunta Respondida',
        problem: 'Problema',
        description: 'Descrição',
        affectedAudience: 'Público',
        level: NivelCurso.INTERMEDIARIO,
        scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: new Date('2026-09-01'),
        createdAt: new Date('2026-09-01'),
        skills: [],
        references: [],
        questions: [
          {
            id: 10,
            text: 'Como serão as reuniões?',
            askedAt: new Date('2026-09-02T10:00:00Z'),
            answerText: 'Serão semanais via Google Meet.',
            answeredAt: new Date('2026-09-02T11:00:00Z'),
            answeredBy: 'Renata Vasconcelos, Hospital das Clínicas',
            technicalText: 'Reuniões remotas com periodicidade semanal.',
            teacher: { name: 'Prof. Ana' },
          },
        ],
      };

      prismaMock.demand.findUnique.mockResolvedValue(updatedDemand);

      const result = await service.answerQuestion(
        '10',
        '1',
        '10',
        'Serão semanais via Google Meet.',
      );

      expect(prismaMock.demandQuestion.updateMany).toHaveBeenCalledWith({
        where: {
          id: 10,
          OR: [
            { answerText: null },
            { answerText: { not: 'Serão semanais via Google Meet.' } },
          ],
        },
        data: expect.objectContaining({
          answerText: 'Serão semanais via Google Meet.',
          answeredBy: 'Renata Vasconcelos, Hospital das Clínicas',
          technicalText: null,
        }) as Record<string, unknown>,
      });
      expect(technicalTexts.answerSaved).toHaveBeenCalledWith(prismaMock, 10);
      // A versão técnica é só do docente
      expect(result.questions[0].replies[0]).not.toHaveProperty(
        'technicalText',
      );

      expect(result.questions[0].replies).toHaveLength(1);
      expect(result.questions[0].replies[0].text).toBe(
        'Serão semanais via Google Meet.',
      );
    });

    it('deve rejeitar resposta vazia', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);

      await expect(
        service.answerQuestion('10', '1', '10', '   '),
      ).rejects.toThrow(BadRequestException);
    });

    it.each([
      [
        'aceita resposta com turma na demanda, se cabe outra',
        2,
        { 1: 1 },
        true,
      ],
      ['rejeita resposta sem lugar na demanda', 1, { 1: 1 }, false],
      ['rejeita resposta quando outra demanda lotou', 1, { 2: 1 }, false],
    ])('%s', async (_, limit, taken, accepts) => {
      occupy(limit, taken);
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue({ id: 1, partnerId: 1 });
      prismaMock.demandQuestion.findFirst.mockResolvedValue(null);

      await expect(
        service.answerQuestion('10', '1', '10', 'Resposta válida'),
      ).rejects.toThrow(
        accepts ? 'Pergunta não encontrada.' : /fora do cardápio/,
      );
    });

    it('deve lançar NotFoundException se a pergunta não for encontrada', async () => {
      prismaMock.partner.findUnique.mockResolvedValue(mockPartner);
      prismaMock.demand.findFirst.mockResolvedValue({
        id: 1,
        partnerId: 1,
        projects: [],
      });
      prismaMock.demandQuestion.findFirst.mockResolvedValue(null);

      await expect(
        service.answerQuestion('10', '1', '999', 'Resposta válida'),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
