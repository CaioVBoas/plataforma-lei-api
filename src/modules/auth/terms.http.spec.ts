import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../../database/prisma.service';
import { EmailSender } from '../notifications/emailSender';
import { TermsController } from '../terms/terms.controller';
import {
  TERMS_NOT_ACCEPTED_MESSAGE,
  TERMS_OUTDATED_MESSAGE,
  TERMS_VERSION,
} from '../terms/terms';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { VerificationCodesService } from './verificationCodes.service';

const professor = {
  email: 'joao@cin.ufpe.br',
  password: 'senhaSegura123',
  name: 'João Pereira',
  department: 'Centro de Informática',
  courseKeys: ['banco-de-dados'],
};

const partner = {
  email: 'contato@ongverde.org',
  password: 'senhaSegura123',
  name: 'ONG Verde Recife',
  type: 'ORGANIZACAO_SOCIAL_ONG',
  location: 'Recife',
  focalName: 'Ana Souza',
  focalRole: 'Coordenadora',
  classLimit: 3,
};

describe('aceite dos termos nas rotas de cadastro', () => {
  let app: INestApplication<App>;

  const prisma = {
    user: { findUnique: jest.fn() },
    partner: { findMany: jest.fn() },
    $transaction: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AuthController, TermsController],
      providers: [
        AuthService,
        VerificationCodesService,
        { provide: PrismaService, useValue: prisma },
        { provide: JwtService, useValue: {} },
        { provide: EmailSender, useValue: { send: jest.fn() } },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    app = module.createNestApplication();
    // A mesma configuração de `main.ts`.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => jest.clearAllMocks());

  it('devolve a versão vigente sem login', async () => {
    await request(app.getHttpServer())
      .get('/terms')
      .expect(200, { version: TERMS_VERSION });
  });

  describe.each([
    ['/auth/register/professor/code', professor],
    ['/auth/register/professor', { ...professor, code: '123456' }],
    ['/auth/register/partner/code', partner],
    ['/auth/register/partner', { ...partner, code: '123456' }],
  ])('%s', (path, body) => {
    const send = (acceptedTermsVersion: unknown) =>
      request(app.getHttpServer())
        .post(path)
        .send({ ...body, acceptedTermsVersion });

    it.each([undefined, null, '', '  ', true])(
      'sem aceite (%p) responde 400 com o código, antes de tocar no banco',
      async (accepted) => {
        await send(accepted).expect(400, {
          statusCode: 400,
          error: 'Bad Request',
          message: TERMS_NOT_ACCEPTED_MESSAGE,
          code: 'TERMS_NOT_ACCEPTED',
        });
        expect(prisma.user.findUnique).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );

    it('com outra versão responde 409 com o código', async () => {
      await send('2025-01').expect(409, {
        statusCode: 409,
        error: 'Conflict',
        message: TERMS_OUTDATED_MESSAGE,
        code: 'TERMS_OUTDATED',
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
