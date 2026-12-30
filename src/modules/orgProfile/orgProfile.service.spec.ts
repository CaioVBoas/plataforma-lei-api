import {
  fakeSeats,
  fakeMatchQueue,
} from '../matchmaking/matchmaking.fake-spec';
import { SeatTracker } from '../matchmaking/seatTracker.service';
import { MatchQueue } from '../matchmaking/matchQueue.service';
import { fakeNotices } from '../notices/notices.fake-spec';
import { Notices } from '../notices/notices.service';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { TipoParceiro } from '@prisma/client';
import { BusinessRuleException } from '../../common/exceptions/businessRule.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthService } from '../auth/auth.service';
import { COUNTING_PROJECT } from '../projects/projects.rules';
import { OrgProfileService } from './orgProfile.service';

const notices = fakeNotices();

describe('OrgProfileService', () => {
  let service: OrgProfileService;

  type FindUniqueCall = {
    where: Record<string, unknown>;
    select: Record<string, unknown>;
  };
  type UpdateCall = FindUniqueCall & { data: Record<string, unknown> };

  const prisma = {
    partner: {
      findUnique: jest.fn<Promise<unknown>, [FindUniqueCall]>(),
      findUniqueOrThrow: jest.fn<Promise<unknown>, [FindUniqueCall]>(),
      update: jest.fn<Promise<unknown>, [UpdateCall]>(),
      updateMany: jest.fn<Promise<{ count: number }>, [UpdateCall]>(),
    },
    demand: { updateMany: jest.fn() },
    project: { findMany: jest.fn(), updateMany: jest.fn() },
    demandWatcher: { deleteMany: jest.fn() },
    panelRequest: { deleteMany: jest.fn() },
    demandQuestion: { updateMany: jest.fn() },
    demandInvitation: { updateMany: jest.fn() },
    triageJob: { deleteMany: jest.fn() },
    triageAnswer: { deleteMany: jest.fn() },
    aiRun: { updateMany: jest.fn() },
    user: { delete: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn<unknown, [(client: unknown) => unknown]>(),
  };
  const authService = { discardCodes: jest.fn() };

  const LOGIN_EMAIL = 'renata.vasconcelos@exemplo.org.br';

  const stored = (overrides: Record<string, unknown> = {}) => ({
    id: 7,
    name: 'Hospital das Clínicas',
    type: TipoParceiro.ORGAO_PUBLICO,
    location: 'Cidade Universitária, Recife',
    about: 'Hospital universitário federal.',
    audience: 'Pacientes do SUS',
    site: 'hc.ufpe.br',
    meetingCadence: 'Quinzenal',
    onSiteVisit: 'Recebe a turma',
    logo: null,
    cover: null,
    focalName: 'Renata Vasconcelos',
    focalRole: 'Coordenadora',
    contactEmail: null,
    phone: '(81) 98765-4321',
    channel: 'E-mail institucional',
    tutorialSeen: false,
    classLimit: null,
    user: { email: LOGIN_EMAIL },
    ...overrides,
  });

  const lastUpdateData = () => prisma.partner.updateMany.mock.calls[0][0].data;

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma.partner.findUnique.mockResolvedValue(stored());
    prisma.partner.updateMany.mockResolvedValue({ count: 1 });
    prisma.partner.findUniqueOrThrow.mockResolvedValue(stored());
    prisma.$transaction.mockImplementation((callback) => callback(prisma));
    prisma.$queryRaw.mockResolvedValue([{ email: LOGIN_EMAIL }]);
    prisma.project.findMany.mockResolvedValue([{ id: 40 }]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrgProfileService,
        { provide: Notices, useValue: notices },
        { provide: SeatTracker, useValue: fakeSeats() },
        { provide: MatchQueue, useValue: fakeMatchQueue() },
        { provide: PrismaService, useValue: prisma },
        { provide: AuthService, useValue: authService },
      ],
    }).compile();

    service = module.get<OrgProfileService>(OrgProfileService);
  });

  describe('conta do representante', () => {
    it('busca a organização pelo usuário do token', async () => {
      await service.getAccount('3');

      expect(prisma.partner.findUnique.mock.calls[0][0].where).toEqual({
        userId: 3,
      });
    });

    it('expõe o ponto focal como representante, com o e-mail do login', async () => {
      await expect(service.getAccount('3')).resolves.toEqual({
        organizationId: '7',
        name: 'Renata Vasconcelos',
        email: LOGIN_EMAIL,
        position: 'Coordenadora',
        phone: '(81) 98765-4321',
        tutorialSeen: false,
        classLimitDefined: false,
      });
    });

    it('troca nulos por texto vazio', async () => {
      prisma.partner.findUnique.mockResolvedValue(
        stored({ focalName: null, focalRole: null, phone: null }),
      );

      const account = await service.getAccount('3');

      expect(account).toMatchObject({ name: '', position: '', phone: '' });
    });

    it('grava nome e cargo nas colunas do ponto focal', async () => {
      await service.updateAccount('3', {
        name: ' Ana Souza ',
        position: 'Diretora',
        phone: '(81) 90000-0000',
      });

      expect(prisma.partner.updateMany.mock.calls[0][0].where).toEqual({
        userId: 3,
      });
      expect(lastUpdateData()).toMatchObject({
        focalName: 'Ana Souza',
        focalRole: 'Diretora',
        phone: '(81) 90000-0000',
      });
    });

    it('marca o tutorial como visto sem tocar nos outros campos', async () => {
      await service.updateAccount('3', { tutorialSeen: true });

      const data = lastUpdateData();
      expect(data.tutorialSeen).toBe(true);
      expect(data.focalName).toBeUndefined();
      expect(data.phone).toBeUndefined();
    });
  });

  describe('limite de turmas', () => {
    it('informa na conta que já foi definido, sem devolver o valor', async () => {
      prisma.partner.findUnique.mockResolvedValue(stored({ classLimit: 4 }));

      const account = await service.getAccount('3');

      expect(account.classLimitDefined).toBe(true);
      expect(account).not.toHaveProperty('classLimit');
    });

    it('grava só se a organização do token ainda não tiver limite', async () => {
      await service.setClassLimit('3', { classLimit: 4 });

      expect(prisma.partner.findUnique.mock.calls[0][0].where).toEqual({
        userId: 3,
      });
      expect(prisma.partner.updateMany).toHaveBeenCalledWith({
        where: { id: 7, classLimit: null },
        data: { classLimit: 4 },
      });
    });

    it('recusa a segunda tentativa com 422', async () => {
      prisma.partner.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.setClassLimit('3', { classLimit: 9 }),
      ).rejects.toThrow(
        new BusinessRuleException('O limite de turmas já foi definido.'),
      );
    });
  });

  describe('perfil institucional', () => {
    it('devolve organização e contato no formato do front', async () => {
      const profile = await service.getProfile('3');

      expect(profile).toEqual({
        organization: {
          id: '7',
          name: 'Hospital das Clínicas',
          type: TipoParceiro.ORGAO_PUBLICO,
          location: 'Cidade Universitária, Recife',
          about: 'Hospital universitário federal.',
          audience: 'Pacientes do SUS',
          site: 'hc.ufpe.br',
          meetingCadence: 'Quinzenal',
          onSiteVisit: 'Recebe a turma',
          history: [],
        },
        contact: {
          focalName: 'Renata Vasconcelos',
          focalRole: 'Coordenadora',
          email: LOGIN_EMAIL,
          channel: 'E-mail institucional',
        },
      });
    });

    it('usa o e-mail do contato quando ele difere do login', async () => {
      prisma.partner.findUnique.mockResolvedValue(
        stored({ contactEmail: 'regulacao@exemplo.org.br' }),
      );

      const profile = await service.getProfile('3');

      expect(profile.contact.email).toBe('regulacao@exemplo.org.br');
    });

    it('inclui logo e capa quando existem', async () => {
      prisma.partner.findUnique.mockResolvedValue(
        stored({
          logo: 'data:image/png;base64,AAAA',
          cover: 'data:image/jpeg;base64,BBBB',
        }),
      );

      const { organization } = await service.getProfile('3');

      expect(organization.logo).toBe('data:image/png;base64,AAAA');
      expect(organization.cover).toBe('data:image/jpeg;base64,BBBB');
    });

    it('grava os dados institucionais e o contato', async () => {
      await service.updateProfile('3', {
        type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
        site: ' hc.ufpe.br ',
        contact: {
          focalName: 'Ana Souza',
          focalRole: 'Diretora',
          email: 'Regulacao@Exemplo.org.br',
          channel: 'WhatsApp',
        },
      });

      expect(lastUpdateData()).toMatchObject({
        type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
        site: 'hc.ufpe.br',
        focalName: 'Ana Souza',
        focalRole: 'Diretora',
        channel: 'WhatsApp',
        contactEmail: 'regulacao@exemplo.org.br',
      });
    });

    it('não grava contactEmail quando é o mesmo e-mail do login', async () => {
      await service.updateProfile('3', {
        contact: { focalName: 'Renata', email: LOGIN_EMAIL.toUpperCase() },
      });

      expect(lastUpdateData().contactEmail).toBeNull();
    });

    it('não mexe no contato quando ele não vem no corpo', async () => {
      await service.updateProfile('3', { about: 'Novo texto' });

      const data = lastUpdateData();
      expect(data).not.toHaveProperty('focalName');
      expect(data).not.toHaveProperty('contactEmail');
    });
  });

  describe('imagens', () => {
    it('grava o logo enviado e deixa a capa como está', async () => {
      await service.updateImages('3', { logo: 'data:image/png;base64,AAAA' });

      const data = lastUpdateData();
      expect(data.logo).toBe('data:image/png;base64,AAAA');
      expect(data.cover).toBeUndefined();
    });

    it('remove a imagem quando chega texto vazio', async () => {
      await service.updateImages('3', { cover: '' });

      expect(lastUpdateData().cover).toBeNull();
    });
  });

  describe('deleteAccount', () => {
    it('apaga o login e os dados do representante, sem tocar no perfil', async () => {
      await service.deleteAccount('3', { typedEmail: LOGIN_EMAIL });

      const { accountDeletedAt, ...data } =
        prisma.partner.update.mock.calls[0][0].data;
      expect(accountDeletedAt).toBeInstanceOf(Date);
      expect(data).toEqual({
        userId: null,
        focalName: 'Representante que saiu da plataforma',
        focalRole: null,
        phone: null,
        contactEmail: null,
        channel: null,
        logo: null,
        cover: null,
      });
      expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 3 } });
      expect(authService.discardCodes).toHaveBeenCalledWith(
        prisma,
        LOGIN_EMAIL,
      );
    });

    it('tira o nome do representante das respostas, mantendo a organização', async () => {
      await service.deleteAccount('3', { typedEmail: LOGIN_EMAIL });

      expect(prisma.demandQuestion.updateMany).toHaveBeenCalledWith({
        where: {
          demand: { partnerId: 7 },
          answeredBy: { not: 'Hospital das Clínicas' },
        },
        data: {
          answeredBy:
            'Representante que saiu da plataforma, Hospital das Clínicas',
        },
      });
    });

    it('encerra as propostas que ninguém mais responderia', async () => {
      await service.deleteAccount('3', { typedEmail: LOGIN_EMAIL });

      expect(prisma.project.findMany).toHaveBeenCalledWith({
        where: {
          AND: [{ demand: { partnerId: 7 } }, { stage: { in: ['ENVIADA'] } }],
        },
        select: { id: true },
      });
      expect(prisma.project.updateMany).toHaveBeenLastCalledWith({
        where: { id: { in: [40] } },
        data: {
          stage: 'DESISTIDA',
          endedAt: expect.any(Date) as Date,
          endedBy: 'ORGANIZACAO',
          endReason: null,
        },
      });
    });

    it('avisa as turmas que continuam ligadas à organização', async () => {
      prisma.project.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 41 }]);

      await service.deleteAccount('3', { typedEmail: LOGIN_EMAIL });

      expect(prisma.project.findMany).toHaveBeenLastCalledWith({
        where: { demand: { partnerId: 7 }, ...COUNTING_PROJECT },
        select: { id: true },
      });
      expect(notices.project).toHaveBeenCalledWith(
        prisma,
        41,
        'organization_left_project',
      );
    });

    it('não mexe em nada quando o e-mail digitado não confere', async () => {
      await expect(
        service.deleteAccount('3', { typedEmail: 'outra@exemplo.org.br' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  it('responde 404 quando o usuário não tem organização', async () => {
    prisma.partner.findUnique.mockResolvedValue(null);
    prisma.partner.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.getProfile('3')).rejects.toThrow(NotFoundException);
    await expect(service.updateImages('3', { logo: '' })).rejects.toThrow(
      'Perfil de organização não encontrado.',
    );
  });
});
