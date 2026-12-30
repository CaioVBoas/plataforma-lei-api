import {
  Controller,
  Get,
  INestApplication,
  Logger,
  Param,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PapelUsuario } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { JwtAuthGuard } from './../src/modules/auth/guards/jwtAuth.guard';
import {
  EmailSender,
  SendMailOptions,
} from './../src/modules/notifications/emailSender';

process.env.ERROR_ALERT_EMAIL = 'alerta@plei.invalid';

@Controller('falha')
class FailingController {
  @Get(':item')
  @UseGuards(JwtAuthGuard)
  fail(@Param('item') item: string): never {
    throw new TypeError(`falhou para ${item}`);
  }
}

describe('Registro de erros (Postgres real, remetente falso)', () => {
  const sent: SendMailOptions[] = [];
  const email = `${randomUUID()}@ufpe.br`;
  let app: INestApplication<App>;
  let db: PrismaService;
  let log: jest.SpyInstance;
  let token: string;
  let userId: number;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [FailingController],
    })
      .overrideProvider(EmailSender)
      .useValue({
        send: (mail: SendMailOptions) => {
          sent.push(mail);
          return Promise.resolve();
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
    const user = await db.user.create({
      data: { email, passwordHash: 'x', role: PapelUsuario.DOCENTE },
    });
    userId = user.id;
    token = app
      .get(JwtService)
      .sign({ sub: String(userId), email, role: Role.PROFESSOR });
  });

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => log.mockRestore());

  afterAll(async () => {
    delete process.env.ERROR_ALERT_EMAIL;
    await db.user.delete({ where: { id: userId } });
    await app.close();
  });

  it('responde como antes, com o id do erro, e registra o padrão da rota', async () => {
    const response = await request(app.getHttpServer())
      .get('/falha/a@exemplo.org?chave=segredo')
      .set('Authorization', `Bearer ${token}`)
      .expect(500);

    expect(response.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
    const id = response.headers['x-error-id'];
    expect(log).toHaveBeenCalledTimes(1);
    const [[line]] = log.mock.calls as [string][];
    expect(line).toContain(
      `Erro ${id}: GET /falha/:item 500 usuario=${userId} TypeError: falhou para [e-mail removido]`,
    );
    expect(line).not.toMatch(/a@exemplo|segredo|Bearer/);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('alerta@plei.invalid');
    expect(sent[0].text).toContain(id);
  });

  it('não registra 4xx nem muda a resposta', async () => {
    const unauthorized = await request(app.getHttpServer())
      .get('/falha/x')
      .expect(401);
    const badJson = await request(app.getHttpServer())
      .post('/client-errors')
      .set('Content-Type', 'application/json')
      .send('{"message":')
      .expect(400);

    expect(unauthorized.headers['x-error-id']).toBeUndefined();
    expect(unauthorized.body).toEqual({
      statusCode: 401,
      message: 'Unauthorized',
    });
    expect(badJson.body).toMatchObject({ statusCode: 400 });
    expect(log).not.toHaveBeenCalled();
  });

  it('o healthcheck com o banco fora mantém o corpo do 503', async () => {
    jest.spyOn(db, '$queryRaw').mockRejectedValueOnce(new Error('fora'));

    const response = await request(app.getHttpServer())
      .get('/health')
      .expect(503);

    expect(response.body).toEqual({ status: 'error', database: 'down' });
    expect(response.headers['x-error-id']).toBeDefined();
  });

  it('recebe o erro do site sem login e recusa o que passa do tamanho', async () => {
    await request(app.getHttpServer())
      .post('/client-errors')
      .send({ message: 'tela quebrou', path: '/projetos/:id' })
      .expect(204);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('mensagem=tela quebrou'),
    );

    for (const body of [
      { message: 'x'.repeat(501), path: '/' },
      { message: 'x', stack: 'x'.repeat(4001), path: '/' },
      { message: 'x', path: 'x'.repeat(201) },
      { message: 'x', path: '/', email: 'a@exemplo.org' },
    ]) {
      await request(app.getHttpServer())
        .post('/client-errors')
        .send(body)
        .expect(400);
    }
    expect(log).toHaveBeenCalledTimes(1);
  });
});
