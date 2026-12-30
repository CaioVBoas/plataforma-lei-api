import {
  fakeSeats,
  fakeMatchQueue,
} from '../matchmaking/matchmaking.fake-spec';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { fakeNotices } from '../notices/notices.fake-spec';
import { Notices } from '../notices/notices.service';
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../database/prisma.service';
import { AuthService } from '../auth/auth.service';
import { AccountService } from './account.service';

const notices = fakeNotices();

describe('AccountService', () => {
  let service: AccountService;

  type FindUniqueCall = {
    where: Record<string, unknown>;
    select: Record<string, unknown>;
  };
  type UpdateCall = FindUniqueCall & { data: Record<string, unknown> };

  const prisma = {
    professor: {
      findUnique: jest.fn<Promise<unknown>, [FindUniqueCall]>(),
      findUniqueOrThrow: jest.fn<Promise<unknown>, [FindUniqueCall]>(),
      update: jest.fn<Promise<unknown>, [UpdateCall]>(),
      updateMany: jest.fn<Promise<unknown>, [UpdateCall]>(),
    },
    user: {
      findUnique: jest.fn<Promise<unknown>, [FindUniqueCall]>(),
      update: jest.fn<Promise<unknown>, [UpdateCall]>(),
      delete: jest.fn<Promise<unknown>, [Record<string, unknown>]>(),
    },
    course: { findMany: jest.fn(), deleteMany: jest.fn(), count: jest.fn() },
    courseProfessor: { deleteMany: jest.fn() },
    professorCatalogCourse: { deleteMany: jest.fn() },
    demand: { updateMany: jest.fn() },
    triageAnswer: { deleteMany: jest.fn() },
    demandInvitation: { deleteMany: jest.fn() },
    demandQuestion: {
      deleteMany: jest.fn(),
      count: jest.fn(),
      updateMany: jest.fn(),
    },
    demandWatcher: { deleteMany: jest.fn() },
    partner: { findMany: jest.fn() },
    project: { findMany: jest.fn(), updateMany: jest.fn() },
    emailNotice: { deleteMany: jest.fn() },
    proposalSection: { deleteMany: jest.fn() },
    projectMilestone: { updateMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn<unknown, [(client: unknown) => unknown]>(),
  };

  const authService = { discardCodes: jest.fn() };

  const stored = (overrides: Record<string, unknown> = {}) => ({
    name: 'Paola Accioly',
    department: 'Centro de Informática',
    phone: '(81) 99876-1234',
    photo: null,
    tutorialSeen: false,
    signupStatus: 'APROVADO',
    catalogCourses: [],
    user: { email: 'paola.accioly@ufpe.br' },
    ...overrides,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((callback) => callback(prisma));
    prisma.$queryRaw.mockResolvedValue([{ email: 'paola.accioly@ufpe.br' }]);
    prisma.course.findMany.mockResolvedValue([]);
    prisma.partner.findMany.mockResolvedValue([]);
    prisma.project.findMany.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AccountService,
        { provide: Notices, useValue: notices },
        { provide: SeatTracker, useValue: fakeSeats() },
        { provide: MatchQueue, useValue: fakeMatchQueue() },
        { provide: PrismaService, useValue: prisma },
        { provide: AuthService, useValue: authService },
      ],
    }).compile();

    service = module.get<AccountService>(AccountService);
  });

  describe('get', () => {
    it('busca o docente pelo usuário do token', async () => {
      prisma.professor.findUnique.mockResolvedValue(stored());

      await service.get('4');

      expect(prisma.professor.findUnique.mock.calls[0][0].where).toEqual({
        userId: 4,
      });
    });

    it('devolve o contrato Account do front, com o e-mail do login', async () => {
      prisma.professor.findUnique.mockResolvedValue(stored());

      await expect(service.get('4')).resolves.toEqual({
        name: 'Paola Accioly',
        email: 'paola.accioly@ufpe.br',
        department: 'Centro de Informática',
        phone: '(81) 99876-1234',
        tutorialSeen: false,
        signupStatus: 'APPROVED',
        courses: [],
      });
    });

    it('troca telefone nulo por texto vazio e omite a foto ausente', async () => {
      prisma.professor.findUnique.mockResolvedValue(stored({ phone: null }));

      const account = await service.get('4');

      expect(account.phone).toBe('');
      expect(account).not.toHaveProperty('photo');
    });

    it('inclui a foto quando existe', async () => {
      prisma.professor.findUnique.mockResolvedValue(
        stored({ photo: 'data:image/jpeg;base64,AAAA' }),
      );

      const account = await service.get('4');

      expect(account.photo).toBe('data:image/jpeg;base64,AAAA');
    });

    it('não seleciona o passwordHash', async () => {
      prisma.professor.findUnique.mockResolvedValue(stored());

      await service.get('4');

      expect(
        JSON.stringify(prisma.professor.findUnique.mock.calls[0][0].select),
      ).not.toContain('passwordHash');
    });

    it('responde 404 quando o usuário não tem perfil de docente', async () => {
      prisma.professor.findUnique.mockResolvedValue(null);

      await expect(service.get('4')).rejects.toThrow(NotFoundException);
    });

    it('rejeita sub inválido com 401 antes de consultar o banco', async () => {
      await expect(service.get('abc')).rejects.toThrow(UnauthorizedException);
      expect(prisma.professor.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    beforeEach(() => {
      prisma.professor.updateMany.mockResolvedValue({ count: 1 });
      prisma.professor.findUniqueOrThrow.mockResolvedValue(stored());
    });

    it('grava só os campos enviados', async () => {
      await service.update('4', { phone: ' (81) 90000-0000 ' });

      const { where, data } = prisma.professor.updateMany.mock.calls[0][0];

      expect(where).toEqual({ userId: 4 });
      expect(data).toMatchObject({ phone: '(81) 90000-0000' });
      expect(data.name).toBeUndefined();
      expect(data.photo).toBeUndefined();
      expect(data.tutorialSeen).toBeUndefined();
    });

    it('grava a foto enviada como data URL', async () => {
      await service.update('4', { photo: 'data:image/jpeg;base64,AAAA' });

      expect(prisma.professor.updateMany.mock.calls[0][0].data.photo).toBe(
        'data:image/jpeg;base64,AAAA',
      );
    });

    it('remove a foto quando chega texto vazio', async () => {
      await service.update('4', { photo: '' });

      expect(
        prisma.professor.updateMany.mock.calls[0][0].data.photo,
      ).toBeNull();
    });

    it('marca o tutorial como visto', async () => {
      prisma.professor.findUniqueOrThrow.mockResolvedValue(
        stored({ tutorialSeen: true }),
      );

      const account = await service.update('4', { tutorialSeen: true });

      expect(
        prisma.professor.updateMany.mock.calls[0][0].data.tutorialSeen,
      ).toBe(true);
      expect(account.tutorialSeen).toBe(true);
    });

    it('responde 404 quando o usuário não tem perfil de docente', async () => {
      prisma.professor.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.update('4', { phone: '1' })).rejects.toThrow(
        NotFoundException,
      );
    });

    it.each([
      ['apagada', []],
      ['anonimizada', [{ email: 'b1f0@deleted.local' }]],
    ])('não grava nada numa conta %s', async (_, rows) => {
      prisma.$queryRaw.mockResolvedValue(rows);

      await expect(service.update('4', { phone: '1' })).rejects.toThrow(
        'Esta conta já foi excluída.',
      );
      expect(prisma.professor.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('changePassword', () => {
    it('valida a senha atual e grava o novo hash', async () => {
      const passwordHash = await bcrypt.hash('senhaAntiga123', 10);
      prisma.user.findUnique.mockResolvedValue({ id: 4, passwordHash });
      prisma.user.update.mockResolvedValue({ id: 4 });

      await service.changePassword('4', {
        current: 'senhaAntiga123',
        next: 'senhaNova456',
        confirm: 'senhaNova456',
      });

      expect(prisma.user.update).toHaveBeenCalledTimes(1);
    });

    it('rejeita quando a senha atual não confere', async () => {
      const passwordHash = await bcrypt.hash('senhaAntiga123', 10);
      prisma.user.findUnique.mockResolvedValue({ id: 4, passwordHash });

      await expect(
        service.changePassword('4', {
          current: 'errada123',
          next: 'senhaNova456',
          confirm: 'senhaNova456',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('deleteAccount', () => {
    const typedEmail = 'paola.accioly@ufpe.br';

    beforeEach(() => {
      prisma.professor.findUnique.mockResolvedValue(
        stored({ id: 1, userId: 4 }),
      );
      prisma.course.count.mockResolvedValue(0);
      prisma.demandQuestion.count.mockResolvedValue(0);
    });

    it('apaga o usuário quando nada dele interessa a outra pessoa', async () => {
      await service.deleteAccount('4', { typedEmail });

      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 4 } });
      expect(prisma.professor.update).not.toHaveBeenCalled();
    });

    it.each([
      ['turma com projeto ou co-docente', prisma.course.count],
      ['pergunta respondida', prisma.demandQuestion.count],
    ])('anonimiza em vez de apagar quando sobra %s', async (_, count) => {
      count.mockResolvedValue(1);

      await service.deleteAccount('4', { typedEmail });

      expect(prisma.user.delete).not.toHaveBeenCalled();
      expect(prisma.professor.update.mock.calls[0][0].data).toEqual({
        name: 'Docente que saiu da plataforma',
        phone: null,
        photo: null,
        academicRole: 'Docente',
      });
      const { data } = prisma.user.update.mock.calls[0][0];
      expect(data.passwordHash).toBe('');
      expect(data.email).toMatch(/^[0-9a-f-]{36}@deleted\.local$/);
    });

    it('desiste do que está aberto nas turmas que ficam sem docente', async () => {
      await service.deleteAccount('4', { typedEmail });

      const [{ where }] = prisma.project.findMany.mock.calls[0] as [
        { where: { AND: unknown[] } },
      ];
      const [{ data }] = prisma.project.updateMany.mock.calls.findLast(
        ([call]) => 'stage' in (call as { data: object }).data,
      ) as [{ data: unknown }];
      expect(where.AND[1]).toEqual({
        stage: { in: ['ENVIADA', 'EM_NEGOCIACAO'] },
      });
      expect(data).toEqual({
        stage: 'DESISTIDA',
        endedAt: expect.any(Date) as Date,
        endedBy: 'DOCENTE',
        endReason: null,
      });
    });

    it('pausa o que está registrado e avisa a organização', async () => {
      prisma.project.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 40 }]);

      await service.deleteAccount('4', { typedEmail });

      expect(prisma.project.updateMany).toHaveBeenLastCalledWith({
        where: { id: { in: [40] } },
        data: { pausedAt: expect.any(Date) as Date },
      });
      expect(notices.project.mock.calls).toEqual([
        [prisma, 40, 'project_paused'],
      ]);
    });

    it('descarta os códigos de verificação do e-mail excluído', async () => {
      await service.deleteAccount('4', { typedEmail });

      expect(authService.discardCodes).toHaveBeenCalledWith(prisma, typedEmail);
    });

    it('não mexe em nada quando o e-mail digitado não confere', async () => {
      await expect(
        service.deleteAccount('4', { typedEmail: 'outra@ufpe.br' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.course.findMany).not.toHaveBeenCalled();
      expect(prisma.user.delete).not.toHaveBeenCalled();
      expect(authService.discardCodes).not.toHaveBeenCalled();
    });
  });
});
