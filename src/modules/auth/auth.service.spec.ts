import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { PapelUsuario, Prisma, TipoParceiro } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { Role } from '../../common/enums/role.enum';
import { PrismaService } from '../../database/prisma.service';
import { EmailSender, SendMailOptions } from '../notifications/emailSender';
import { TERMS_VERSION } from '../terms/terms';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  let service: AuthService;

  // Mocks tipados: sem isso, `mock.calls[0][0]` volta como `any` e as
  // asserções deixam de ser verificadas pelo compilador.
  type CreateCall = { data: Record<string, unknown> };
  type FindUniqueCall = {
    where: Record<string, unknown>;
    select: Record<string, unknown>;
  };

  const createMock = () => jest.fn<Promise<unknown>, [CreateCall]>();

  const tx = {
    user: { create: createMock() },
    student: { create: createMock() },
    professor: { create: createMock() },
    catalogCourse: {
      findMany: jest.fn<Promise<{ id: number }[]>, [object]>(),
    },
    partner: {
      create: createMock(),
      findMany: jest.fn<Promise<{ name: string }[]>, [object]>(),
    },
    termsAcceptance: { create: createMock() },
    $executeRaw: jest.fn<Promise<number>, [TemplateStringsArray, string]>(),
  };

  const prisma = {
    user: {
      findUnique: jest.fn<Promise<unknown>, [FindUniqueCall]>(),
      updateMany: jest.fn<Promise<unknown>, [Record<string, unknown>]>(),
    },
    partner: {
      findMany: jest.fn<Promise<{ name: string }[]>, [object]>(),
    },
    catalogCourse: {
      findMany: jest.fn<Promise<{ id: number }[]>, [object]>(),
    },
    $transaction: jest.fn<unknown, [(client: typeof tx) => unknown]>(),
  };

  const jwt = { sign: jest.fn<string, [Record<string, unknown>]>() };

  const emailSender = {
    send: jest.fn<Promise<void>, [SendMailOptions]>(),
  };

  // Variáveis de ambiente que o service lê; cada teste ajusta o que precisa.
  let env: Record<string, string>;
  const config = { get: jest.fn((key: string) => env[key]) };

  // O código que o usuário leria no último e-mail enviado.
  const emailedCode = () => {
    const [message] = emailSender.send.mock.calls.at(-1) ?? [];
    return /\b\d{6}\b/.exec(message?.text ?? '')?.[0] ?? '';
  };

  // Planta um código pendente no service, como se tivesse sido pedido antes.
  const seedCode = (
    purpose: 'cadastro' | 'senha',
    role: 'docente' | 'organizacao',
    email: string,
    code = '123456',
  ) => {
    const now = Date.now();
    service['codes'].set(`${purpose}:${role}:${email.trim().toLowerCase()}`, {
      code,
      sentAt: now,
      expiresAt: now + 10 * 60 * 1000,
      attempts: 0,
    });
  };

  const uniqueViolation = (target: string[]) =>
    new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '7.10.0',
      meta: { target },
    });

  beforeEach(async () => {
    jest.clearAllMocks();

    prisma.$transaction.mockImplementation((callback) => callback(tx));
    prisma.catalogCourse.findMany.mockResolvedValue([{ id: 7 }]);
    tx.catalogCourse.findMany.mockResolvedValue([{ id: 7 }]);
    jwt.sign.mockReturnValue('token-assinado');
    emailSender.send.mockResolvedValue(undefined);
    env = {};

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: jwt },
        { provide: EmailSender, useValue: emailSender },
        { provide: ConfigService, useValue: config },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  describe('registerStudent', () => {
    const dto = {
      email: 'maria@ufpe.br',
      password: 'senhaSegura123',
      name: 'Maria Silva',
      registrationNumber: '2021000123',
    };

    beforeEach(() => {
      tx.user.create.mockResolvedValue({
        id: 1,
        email: dto.email,
        role: PapelUsuario.ESTUDANTE,
      });
      tx.student.create.mockResolvedValue({ name: dto.name });
    });

    it('cria User e Student dentro da mesma transação', async () => {
      await service.registerStudent(dto);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.user.create).toHaveBeenCalledTimes(1);
      expect(tx.student.create).toHaveBeenCalledTimes(1);
      expect(tx.student.create.mock.calls[0][0].data).toMatchObject({
        userId: 1,
        name: dto.name,
        registrationNumber: dto.registrationNumber,
      });
    });

    it('persiste o papel traduzido para o enum do banco', async () => {
      await service.registerStudent(dto);

      expect(tx.user.create.mock.calls[0][0].data).toMatchObject({
        role: PapelUsuario.ESTUDANTE,
      });
    });

    it('armazena a senha como hash, nunca em texto puro', async () => {
      await service.registerStudent(dto);

      const { data } = tx.user.create.mock.calls[0][0];
      const passwordHash = data.passwordHash as string;

      expect(passwordHash).not.toBe(dto.password);
      expect(data).not.toHaveProperty('password');
      await expect(bcrypt.compare(dto.password, passwordHash)).resolves.toBe(
        true,
      );
    });

    it('devolve AuthResponse com id string, papel em inglês e nome do perfil', async () => {
      const result = await service.registerStudent(dto);

      expect(result).toEqual({
        user: {
          id: '1',
          email: dto.email,
          role: Role.STUDENT,
          name: dto.name,
        },
        accessToken: 'token-assinado',
      });
    });

    it('não expõe passwordHash na resposta', async () => {
      const result = await service.registerStudent(dto);

      expect(JSON.stringify(result)).not.toContain('passwordHash');
      expect(result.user).not.toHaveProperty('passwordHash');
    });

    it('traduz e-mail duplicado em 409 com mensagem explícita', async () => {
      tx.user.create.mockRejectedValue(uniqueViolation(['email']));

      await expect(service.registerStudent(dto)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.registerStudent(dto)).rejects.toThrow(
        'E-mail já cadastrado.',
      );
    });

    it('traduz matrícula duplicada em 409', async () => {
      tx.student.create.mockRejectedValue(
        uniqueViolation(['registrationNumber']),
      );

      await expect(service.registerStudent(dto)).rejects.toThrow(
        ConflictException,
      );
      await expect(service.registerStudent(dto)).rejects.toThrow(
        'Matrícula já cadastrada.',
      );
    });

    it('não engole erro que não seja violação de unicidade', async () => {
      tx.user.create.mockRejectedValue(new Error('conexão perdida'));

      await expect(service.registerStudent(dto)).rejects.toThrow(
        'conexão perdida',
      );
    });
  });

  describe('registerProfessor', () => {
    const dto = {
      email: 'joao@cin.ufpe.br',
      password: 'senhaSegura123',
      name: 'João Pereira',
      department: 'Centro de Informática',
      courseKeys: ['banco-de-dados'],
      acceptedTermsVersion: TERMS_VERSION,
      code: '123456',
    };

    beforeEach(() => {
      seedCode('cadastro', 'docente', dto.email);
      tx.user.create.mockResolvedValue({
        id: 2,
        email: dto.email,
        role: PapelUsuario.DOCENTE,
      });
      tx.professor.create.mockResolvedValue({ name: dto.name });
    });

    it('cria User e Professor dentro da mesma transação', async () => {
      await service.registerProfessor(dto);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.user.create).toHaveBeenCalledTimes(1);
      expect(tx.professor.create.mock.calls[0][0].data).toMatchObject({
        userId: 2,
        name: dto.name,
        department: dto.department,
      });
    });

    it('não envia campos do perfil que o cadastro não coleta', async () => {
      await service.registerProfessor(dto);

      const { data } = tx.professor.create.mock.calls[0][0];

      expect(data).not.toHaveProperty('academicRole');
      expect(data).not.toHaveProperty('paused');
      expect(data).not.toHaveProperty('projectsPerSemester');
    });

    it('devolve papel PROFESSOR na resposta', async () => {
      const result = await service.registerProfessor(dto);

      expect(result.user.role).toBe(Role.PROFESSOR);
      expect(result.user.name).toBe(dto.name);
    });

    it('cria o docente em análise e grava as cadeiras escolhidas', async () => {
      await service.registerProfessor(dto);

      expect(tx.professor.create.mock.calls[0][0].data).toMatchObject({
        signupStatus: 'EM_ANALISE',
        catalogCourses: { create: [{ catalogCourseId: 7 }] },
      });
    });

    it('devolve a situação do cadastro, que nasce em análise', async () => {
      tx.professor.create.mockResolvedValue({
        name: dto.name,
        signupStatus: 'EM_ANALISE',
      });

      const result = await service.registerProfessor(dto);

      expect(result.user.signupStatus).toBe('PENDING');
    });

    it('recusa cadeira que saiu do catálogo e não cria o docente', async () => {
      tx.catalogCourse.findMany.mockResolvedValueOnce([]);

      await expect(service.registerProfessor(dto)).rejects.toThrow(
        'Uma das cadeiras escolhidas não está mais no catálogo. Escolha de novo.',
      );

      expect(tx.professor.create).not.toHaveBeenCalled();
    });

    it.each([
      ['ausente', undefined],
      ['em branco', '   '],
    ])('recusa o cadastro com código %s e não cria nada', async (_, code) => {
      await expect(service.registerProfessor({ ...dto, code })).rejects.toThrow(
        BadRequestException,
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa código errado e não cria nada', async () => {
      await expect(
        service.registerProfessor({ ...dto, code: '000000' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa cadastro sem ter pedido código antes', async () => {
      await expect(
        service.registerProfessor({
          ...dto,
          email: 'outro@cin.ufpe.br',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('o código vale uma vez só', async () => {
      await service.registerProfessor(dto);

      await expect(service.registerProfessor(dto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('registerPartner', () => {
    const dto = {
      email: 'contato@ongverde.org',
      password: 'senhaSegura123',
      name: 'ONG Verde Recife',
      type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      location: 'Boa Viagem, Recife',
      focalName: 'Ana Souza',
      focalRole: 'Coordenadora de projetos',
      acceptedTermsVersion: TERMS_VERSION,
      classLimit: 3,
      code: '123456',
    };

    beforeEach(() => {
      seedCode('cadastro', 'organizacao', dto.email);
      tx.user.create.mockResolvedValue({
        id: 3,
        email: dto.email,
        role: PapelUsuario.PARCEIRO,
      });
      tx.partner.create.mockResolvedValue({ name: dto.name });
      tx.partner.findMany.mockResolvedValue([]);
    });

    it('trava o nome normalizado antes de conferir se já existe', async () => {
      await service.registerPartner({ ...dto, name: '  ONG Verde Recife ' });

      expect(tx.$executeRaw.mock.calls[0][1]).toBe('ong verde recife');
      expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.partner.findMany.mock.invocationCallOrder[0],
      );
    });

    it('grava o nome sem os espaços das pontas', async () => {
      await service.registerPartner({ ...dto, name: '  ONG Verde Recife ' });

      expect(tx.partner.create.mock.calls[0][0].data).toMatchObject({
        name: 'ONG Verde Recife',
      });
    });

    it('grava espaços internos simples, com acentos e maiúsculas', async () => {
      await service.registerPartner({
        ...dto,
        name: '  Associação   \t Mar ',
      });

      expect(tx.$executeRaw.mock.calls[0][1]).toBe('associacao mar');
      expect(tx.partner.create.mock.calls[0][0].data).toMatchObject({
        name: 'Associação Mar',
      });
    });

    it('recusa nome de organização existente, mesmo sem conta, sem criar nada', async () => {
      tx.partner.findMany.mockResolvedValue([{ name: 'ong verde recife ' }]);

      await expect(service.registerPartner(dto)).rejects.toThrow(
        new ConflictException(
          'Já existe um cadastro com o nome desta organização. Fale com o L.E.I.',
        ),
      );
      expect(tx.partner.create).not.toHaveBeenCalled();
      expect(jwt.sign).not.toHaveBeenCalled();
    });

    it('cria User e Partner dentro da mesma transação, sem traduzir o type', async () => {
      await service.registerPartner(dto);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.partner.create.mock.calls[0][0].data).toMatchObject({
        userId: 3,
        name: dto.name,
        type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      });
    });

    it('grava o local e o ponto focal informados no cadastro', async () => {
      await service.registerPartner(dto);

      expect(tx.partner.create.mock.calls[0][0].data).toMatchObject({
        location: dto.location,
        focalName: dto.focalName,
        focalRole: dto.focalRole,
      });
    });

    it('grava o limite de turmas informado no cadastro', async () => {
      await service.registerPartner(dto);

      expect(tx.partner.create.mock.calls[0][0].data).toMatchObject({
        classLimit: 3,
      });
    });

    it('devolve o nome da organização, não o do ponto focal', async () => {
      const result = await service.registerPartner(dto);

      expect(result.user.name).toBe(dto.name);
    });

    it('devolve papel ORGANIZATION na resposta', async () => {
      const result = await service.registerPartner(dto);

      expect(result.user.role).toBe(Role.ORGANIZATION);
    });

    it.each([
      ['ausente', undefined],
      ['em branco', '   '],
    ])('recusa o cadastro com código %s e não cria nada', async (_, code) => {
      await expect(service.registerPartner({ ...dto, code })).rejects.toThrow(
        BadRequestException,
      );

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa código errado e não cria nada', async () => {
      await expect(
        service.registerPartner({ ...dto, code: '000000' }),
      ).rejects.toThrow(BadRequestException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('nome da organização ao pedir o código', () => {
    const dto = {
      email: 'outra@exemplo.org',
      password: 'senhaSegura123',
      name: 'ONG Verde Recife',
      type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      location: 'Recife',
      focalName: 'Ana',
      focalRole: 'Coordenadora',
      acceptedTermsVersion: TERMS_VERSION,
      classLimit: 3,
    };

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.partner.findMany.mockResolvedValue([{ name: 'ONG Verde Recife' }]);
    });

    it.each(['ONG Verde Recife', 'ong VERDE recife', '  ONG Verde Recife  '])(
      'recusa "%s" sem enviar e-mail',
      async (name) => {
        await expect(
          service.requestPartnerSignupCode({ ...dto, name }),
        ).rejects.toThrow(ConflictException);
        expect(emailSender.send).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['Associação Mar', 'Associacao  Mar'],
      ['Associacao Mar', ' ASSOCIAÇÃO MAR '],
      ['Associação  Mar', 'associação mar'],
      ['Associação Mar'.normalize('NFD'), 'Associação Mar'.normalize('NFC')],
    ])('trata "%s" e "%s" como o mesmo nome', async (saved, name) => {
      prisma.partner.findMany.mockResolvedValue([{ name: saved }]);

      await expect(
        service.requestPartnerSignupCode({ ...dto, name }),
      ).rejects.toThrow(ConflictException);
    });

    it.each([
      '%',
      'ONG%',
      'ONG Verde Recif_',
      'ONG Verde-Recife',
      'O.N.G Verde Recife',
    ])('compara "%s" ao pé da letra', async (name) => {
      await expect(
        service.requestPartnerSignupCode({ ...dto, name }),
      ).resolves.toMatchObject({ sentTo: dto.email });
    });
  });

  describe('aceite dos termos', () => {
    const base = { email: 'novo@cin.ufpe.br', password: 'senhaSegura123' };
    const accepted = { acceptedTermsVersion: TERMS_VERSION, code: '123456' };
    const professorDto = {
      ...base,
      ...accepted,
      name: 'Novo Docente',
      department: 'Centro de Informática',
      courseKeys: ['banco-de-dados'],
    };
    const partnerDto = {
      ...base,
      ...accepted,
      name: 'ONG Verde Recife',
      type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      location: 'Recife',
      focalName: 'Ana',
      focalRole: 'Coordenadora',
      classLimit: 3,
    };

    beforeEach(() => {
      tx.user.create.mockResolvedValue({
        id: 7,
        email: base.email,
        role: PapelUsuario.DOCENTE,
      });
      tx.professor.create.mockResolvedValue({ name: 'Novo Docente' });
      tx.partner.create.mockResolvedValue({ name: 'ONG Verde Recife' });
      tx.partner.findMany.mockResolvedValue([]);
    });

    it.each([
      ['docente', () => service.registerProfessor(professorDto)],
      ['organizacao', () => service.registerPartner(partnerDto)],
    ] as const)(
      'é gravado junto da conta de %s, na mesma transação',
      async (role, register) => {
        seedCode('cadastro', role, base.email);

        await register();

        expect(tx.termsAcceptance.create).toHaveBeenCalledWith({
          data: { userId: 7, version: TERMS_VERSION },
        });
      },
    );

    it('versão vencida não gasta o código', async () => {
      seedCode('cadastro', 'docente', base.email);

      await expect(
        service.registerProfessor({
          ...professorDto,
          acceptedTermsVersion: 'antiga',
        }),
      ).rejects.toThrow(ConflictException);
      await expect(
        service.registerProfessor(professorDto),
      ).resolves.toBeDefined();
    });
  });

  describe('payload do JWT', () => {
    it('assina exatamente { sub, email, role } com o papel em inglês', async () => {
      tx.user.create.mockResolvedValue({
        id: 7,
        email: 'maria@ufpe.br',
        role: PapelUsuario.ESTUDANTE,
      });
      tx.student.create.mockResolvedValue({ name: 'Maria Silva' });

      await service.registerStudent({
        email: 'maria@ufpe.br',
        password: 'senhaSegura123',
        name: 'Maria Silva',
        registrationNumber: '2021000123',
      });

      expect(jwt.sign).toHaveBeenCalledTimes(1);
      const payload = jwt.sign.mock.calls[0][0];

      expect(payload).toEqual({
        sub: '7',
        email: 'maria@ufpe.br',
        role: Role.STUDENT,
      });
      expect(Object.keys(payload).sort()).toEqual(['email', 'role', 'sub']);
      expect(typeof payload.sub).toBe('string');
    });
  });

  describe('login', () => {
    const password = 'senhaSegura123';
    let passwordHash: string;

    beforeAll(async () => {
      passwordHash = await bcrypt.hash(password, 10);
    });

    const storedUser = () => ({
      id: 1,
      email: 'maria@ufpe.br',
      role: PapelUsuario.ESTUDANTE,
      passwordHash,
      professor: null,
      student: { name: 'Maria Silva' },
      partner: null,
    });

    it('devolve AuthResponse quando as credenciais conferem', async () => {
      prisma.user.findUnique.mockResolvedValue(storedUser());

      const result = await service.login({ email: 'maria@ufpe.br', password });

      expect(result).toEqual({
        user: {
          id: '1',
          email: 'maria@ufpe.br',
          role: Role.STUDENT,
          name: 'Maria Silva',
        },
        accessToken: 'token-assinado',
      });
    });

    it('não expõe passwordHash na resposta', async () => {
      prisma.user.findUnique.mockResolvedValue(storedUser());

      const result = await service.login({ email: 'maria@ufpe.br', password });

      expect(result.user).not.toHaveProperty('passwordHash');
      expect(JSON.stringify(result)).not.toContain(passwordHash);
    });

    it('rejeita senha incorreta com 401', async () => {
      prisma.user.findUnique.mockResolvedValue(storedUser());

      await expect(
        service.login({ email: 'maria@ufpe.br', password: 'senhaErrada123' }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejeita e-mail inexistente com 401', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: 'ninguem@ufpe.br', password }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('usa mensagem idêntica para e-mail inexistente e senha errada', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      const inexistente = await service
        .login({ email: 'ninguem@ufpe.br', password })
        .catch((error: Error) => error.message);

      prisma.user.findUnique.mockResolvedValue(storedUser());
      const senhaErrada = await service
        .login({ email: 'maria@ufpe.br', password: 'senhaErrada123' })
        .catch((error: Error) => error.message);

      expect(inexistente).toBe(senhaErrada);
      expect(inexistente).toBe('Credenciais inválidas.');
    });

    it('não emite token quando a credencial é inválida', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: 'ninguem@ufpe.br', password }),
      ).rejects.toThrow(UnauthorizedException);
      expect(jwt.sign).not.toHaveBeenCalled();
    });
  });

  describe('me', () => {
    it('resolve o usuário a partir do sub do token', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 5,
        email: 'joao@ufpe.br',
        role: PapelUsuario.DOCENTE,
        professor: { name: 'João Pereira' },
        student: null,
        partner: null,
      });

      const result = await service.me('5');

      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 5 } }),
      );
      expect(result).toEqual({
        id: '5',
        email: 'joao@ufpe.br',
        role: Role.PROFESSOR,
        name: 'João Pereira',
      });
    });

    it.each(['abc', '', '1.5', '-1', '0', 'NaN'])(
      'rejeita sub inválido (%s) com 401 antes de consultar o banco',
      async (sub) => {
        await expect(service.me(sub)).rejects.toThrow(UnauthorizedException);
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
      },
    );

    it('rejeita com 401 quando o usuário do token não existe mais', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.me('99')).rejects.toThrow(UnauthorizedException);
    });

    it('não seleciona o passwordHash na consulta', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 5,
        email: 'joao@ufpe.br',
        role: PapelUsuario.DOCENTE,
        professor: { name: 'João Pereira' },
        student: null,
        partner: null,
      });

      await service.me('5');

      const { select } = prisma.user.findUnique.mock.calls[0][0];

      expect(select).not.toHaveProperty('passwordHash');
    });
  });

  describe('resolução do nome a partir do perfil', () => {
    const baseUser = {
      id: 9,
      email: 'alguem@ufpe.br',
      professor: null,
      student: null,
      partner: null,
    };

    it.each([
      ['professor', PapelUsuario.DOCENTE, Role.PROFESSOR],
      ['student', PapelUsuario.ESTUDANTE, Role.STUDENT],
      ['partner', PapelUsuario.PARCEIRO, Role.ORGANIZATION],
    ])('usa o nome do perfil %s', async (profile, papel, role) => {
      prisma.user.findUnique.mockResolvedValue({
        ...baseUser,
        role: papel,
        [profile]: { name: 'Nome do Perfil' },
      });

      const result = await service.me('9');

      expect(result.name).toBe('Nome do Perfil');
      expect(result.role).toBe(role);
    });

    it('omite o campo name quando o usuário não tem perfil', async () => {
      prisma.user.findUnique.mockResolvedValue({
        ...baseUser,
        role: PapelUsuario.ESTUDANTE,
      });

      const result = await service.me('9');

      expect(result).not.toHaveProperty('name');
      expect(Object.keys(result).sort()).toEqual(['email', 'id', 'role']);
    });
  });

  describe('códigos de verificação e recuperação de senha', () => {
    it('gera código de 6 dígitos no cadastro de docente e valida no registro', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      tx.user.create.mockResolvedValue({
        id: 10,
        email: 'novo@cin.ufpe.br',
        role: PapelUsuario.DOCENTE,
      });
      tx.professor.create.mockResolvedValue({ name: 'Novo Docente' });

      const dto = {
        email: 'novo@cin.ufpe.br',
        password: 'senhaSegura123',
        name: 'Novo Docente',
        department: 'Centro de Informática',
        courseKeys: ['banco-de-dados'],
        acceptedTermsVersion: TERMS_VERSION,
      };

      const sent = await service.requestProfessorSignupCode(dto);
      expect(sent.sentTo).toBe('novo@cin.ufpe.br');
      expect(emailedCode()).toMatch(/^\d{6}$/);

      await expect(
        service.registerProfessor({ ...dto, code: '000000' }),
      ).rejects.toThrow(BadRequestException);

      const auth = await service.registerProfessor({
        ...dto,
        code: emailedCode(),
      });
      expect(auth.user.email).toBe('novo@cin.ufpe.br');
    });

    it('permite recuperar a senha com o código enviado', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 5,
        role: PapelUsuario.DOCENTE,
      });
      prisma.user.updateMany.mockResolvedValue({ count: 1 });

      await service.requestPasswordReset({
        role: 'docente',
        email: 'paola@cin.ufpe.br',
      });

      await service.resetPassword({
        role: 'docente',
        email: 'paola@cin.ufpe.br',
        code: emailedCode(),
        password: 'novaSenha123',
        confirm: 'novaSenha123',
      });

      expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
    });

    it('discardCodes apaga só os códigos do e-mail informado', () => {
      seedCode('senha', 'docente', 'paola.accioly@ufpe.br');
      seedCode('cadastro', 'organizacao', 'paola.accioly@ufpe.br');
      seedCode('senha', 'docente', 'outra@ufpe.br');

      service.discardCodes('Paola.Accioly@ufpe.br');

      expect([...service['codes'].keys()]).toEqual([
        'senha:docente:outra@ufpe.br',
      ]);
    });

    describe('demoCode na resposta', () => {
      const dto = {
        email: 'novo@cin.ufpe.br',
        password: 'senhaSegura123',
        name: 'Novo Docente',
        department: 'Centro de Informática',
        courseKeys: ['banco-de-dados'],
        acceptedTermsVersion: TERMS_VERSION,
      };

      beforeEach(() => {
        prisma.user.findUnique.mockResolvedValue(null);
      });

      const requestAndReadResponse = async () => {
        const sent = await service.requestProfessorSignupCode(dto);
        return { sent, emailed: emailedCode() };
      };

      it('não devolve o código por padrão', async () => {
        const { sent } = await requestAndReadResponse();

        expect(sent).not.toHaveProperty('demoCode');
        expect(JSON.stringify(sent)).not.toMatch(/\d{6}/);
      });

      it.each(['false', '', 'TRUE1', '1'])(
        'não devolve o código com EXPOSE_DEMO_CODE=%j',
        async (value) => {
          env = { EXPOSE_DEMO_CODE: value };

          const { sent } = await requestAndReadResponse();

          expect(sent).not.toHaveProperty('demoCode');
        },
      );

      it('devolve o código, igual ao do e-mail, com EXPOSE_DEMO_CODE=true fora de produção', async () => {
        env = { EXPOSE_DEMO_CODE: 'true', APP_ENV: 'development' };

        const { sent, emailed } = await requestAndReadResponse();

        expect(sent.demoCode).toMatch(/^\d{6}$/);
        expect(sent.demoCode).toBe(emailed);
      });

      it('aceita EXPOSE_DEMO_CODE com espaços e caixa diferente', async () => {
        env = { EXPOSE_DEMO_CODE: ' True ' };

        const { sent } = await requestAndReadResponse();

        expect(sent.demoCode).toMatch(/^\d{6}$/);
      });

      it('NÃO devolve o código em produção, mesmo com EXPOSE_DEMO_CODE=true', async () => {
        env = { EXPOSE_DEMO_CODE: 'true', APP_ENV: 'production' };

        const { sent } = await requestAndReadResponse();

        expect(sent).not.toHaveProperty('demoCode');
      });

      it('devolve o código no Docker local, onde a imagem fixa NODE_ENV=production', async () => {
        env = {
          EXPOSE_DEMO_CODE: 'true',
          NODE_ENV: 'production',
          APP_ENV: 'development',
        };

        const { sent } = await requestAndReadResponse();

        expect(sent.demoCode).toMatch(/^\d{6}$/);
      });

      it('vale para os três fluxos', async () => {
        env = { EXPOSE_DEMO_CODE: 'true' };
        prisma.partner.findMany.mockResolvedValue([]);

        const partner = await service.requestPartnerSignupCode({
          email: 'contato@ongverde.org',
          password: 'senhaSegura123',
          name: 'ONG Verde Recife',
          type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
          location: 'Recife',
          focalName: 'Ana',
          focalRole: 'Coordenadora',
          acceptedTermsVersion: TERMS_VERSION,
          classLimit: 3,
        });
        prisma.user.findUnique.mockResolvedValue({
          id: 5,
          role: PapelUsuario.DOCENTE,
        });
        const reset = await service.requestPasswordReset({
          role: 'docente',
          email: 'paola@cin.ufpe.br',
        });

        expect(partner.demoCode).toMatch(/^\d{6}$/);
        expect(reset.demoCode).toMatch(/^\d{6}$/);
      });
    });

    describe('envio por e-mail', () => {
      // O código que o usuário lê no e-mail, não o que a API devolve.
      const codeSentByEmail = () => {
        const [message] = emailSender.send.mock.calls[0];
        return /\b\d{6}\b/.exec(message.text)?.[0] ?? '';
      };

      const professorDto = {
        email: ' novo@cin.ufpe.br ',
        password: 'senhaSegura123',
        name: 'Novo Docente',
        department: 'Centro de Informática',
        courseKeys: ['banco-de-dados'],
        acceptedTermsVersion: TERMS_VERSION,
      };

      const partnerDto = {
        email: 'contato@ongverde.org',
        password: 'senhaSegura123',
        name: 'ONG Verde Recife',
        type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
        location: 'Boa Viagem, Recife',
        focalName: 'Ana Souza',
        focalRole: 'Coordenadora de projetos',
        acceptedTermsVersion: TERMS_VERSION,
        classLimit: 3,
      };

      beforeEach(() => {
        prisma.user.findUnique.mockResolvedValue(null);
        prisma.partner.findMany.mockResolvedValue([]);
        tx.user.create.mockResolvedValue({
          id: 10,
          email: 'novo@cin.ufpe.br',
          role: PapelUsuario.DOCENTE,
        });
        tx.professor.create.mockResolvedValue({ name: 'Novo Docente' });
        tx.partner.create.mockResolvedValue({ name: 'ONG Verde Recife' });
      });

      it('cadastro de docente: envia ao e-mail informado, sem espaços', async () => {
        await service.requestProfessorSignupCode(professorDto);

        expect(emailSender.send).toHaveBeenCalledTimes(1);
        expect(emailSender.send.mock.calls[0][0].to).toBe('novo@cin.ufpe.br');
      });

      it('o código enviado por e-mail é o que o cadastro aceita', async () => {
        await service.requestProfessorSignupCode(professorDto);

        const auth = await service.registerProfessor({
          ...professorDto,
          code: codeSentByEmail(),
        });

        expect(auth.user.email).toBe('novo@cin.ufpe.br');
      });

      it('cadastro de organização: envia o código e ele é aceito', async () => {
        await service.requestPartnerSignupCode(partnerDto);

        expect(emailSender.send.mock.calls[0][0].to).toBe(partnerDto.email);
        await expect(
          service.registerPartner({ ...partnerDto, code: codeSentByEmail() }),
        ).resolves.toBeDefined();
      });

      it('recuperação de senha: envia o código e ele troca a senha', async () => {
        prisma.user.findUnique.mockResolvedValue({
          id: 5,
          role: PapelUsuario.DOCENTE,
        });
        prisma.user.updateMany.mockResolvedValue({ count: 1 });

        await service.requestPasswordReset({
          role: 'docente',
          email: 'paola@cin.ufpe.br',
        });

        expect(emailSender.send.mock.calls[0][0].to).toBe('paola@cin.ufpe.br');
        await service.resetPassword({
          role: 'docente',
          email: 'paola@cin.ufpe.br',
          code: codeSentByEmail(),
          password: 'novaSenha123',
          confirm: 'novaSenha123',
        });
        expect(prisma.user.updateMany).toHaveBeenCalledTimes(1);
      });

      it('o assunto não carrega o código', async () => {
        await service.requestProfessorSignupCode(professorDto);

        expect(emailSender.send.mock.calls[0][0].subject).not.toContain(
          codeSentByEmail(),
        );
      });

      it('não envia e-mail quando uma cadeira saiu do catálogo', async () => {
        prisma.catalogCourse.findMany.mockResolvedValueOnce([]);

        await expect(
          service.requestProfessorSignupCode(professorDto),
        ).rejects.toThrow(BadRequestException);

        expect(emailSender.send).not.toHaveBeenCalled();
      });

      it('não envia e-mail quando o cadastro é recusado', async () => {
        prisma.user.findUnique.mockResolvedValue({ id: 1 });

        await expect(
          service.requestProfessorSignupCode(professorDto),
        ).rejects.toThrow(ConflictException);

        expect(emailSender.send).not.toHaveBeenCalled();
      });

      it('falha de envio vira 503 e o usuário pode tentar de novo na hora', async () => {
        emailSender.send.mockRejectedValueOnce(
          new ServiceUnavailableException('Não foi possível enviar.'),
        );

        await expect(
          service.requestProfessorSignupCode(professorDto),
        ).rejects.toThrow(ServiceUnavailableException);

        // Sem o código apagado, esta chamada falharia com "Espere 30 segundos".
        await expect(
          service.requestProfessorSignupCode(professorDto),
        ).resolves.toMatchObject({ sentTo: 'novo@cin.ufpe.br' });
        expect(emailSender.send).toHaveBeenCalledTimes(2);
      });

      it('o código de um envio que falhou não vale', async () => {
        emailSender.send.mockRejectedValueOnce(new Error('smtp fora'));
        await expect(
          service.requestProfessorSignupCode(professorDto),
        ).rejects.toThrow();

        await expect(
          service.registerProfessor({ ...professorDto, code: '123456' }),
        ).rejects.toThrow(BadRequestException);
      });

      it('respeita a espera de 30 segundos entre envios bem-sucedidos', async () => {
        await service.requestProfessorSignupCode(professorDto);

        await expect(
          service.requestProfessorSignupCode(professorDto),
        ).rejects.toThrow(BadRequestException);
        expect(emailSender.send).toHaveBeenCalledTimes(1);
      });
    });
  });
});
