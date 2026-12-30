import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PapelUsuario, SituacaoCadastro } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { PrismaService } from './../src/database/prisma.service';
import { EmailSender } from './../src/modules/notifications/emailSender';
import { TERMS_VERSION } from './../src/modules/terms/terms';
import { raceAgainst } from './support/raceAgainst';

const PREFIX = `cod${randomUUID().slice(0, 8)}`;
const NEW_PASSWORD = 'novaSenha123';
const ASK_FIRST = 'Peça um código primeiro.';
const LOCK_CODES = 'SELECT 1 FROM "verification_codes" WHERE "email" = $1';

interface Sent {
  demoCode: string;
}

interface Failure {
  message: string;
}

const json = <T>(response: { body: unknown }): T => response.body as T;

const wrongFor = (code: string) => (code === '111111' ? '222222' : '111111');

describe('Códigos de verificação (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let previousExposeDemoCode: string | undefined;
  const userIds: number[] = [];

  const start = async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmailSender)
      .useValue({ send: () => Promise.resolve() })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    db = app.get(PrismaService);
  };

  const restart = async () => {
    await app.close();
    // O pool é estático e fica encerrado; num processo novo ele nasceria de novo.
    Reflect.set(PrismaService, 'pool', undefined);
    await start();
  };

  const http = () => request(app.getHttpServer());

  const teacher = async () => {
    const email = `${PREFIX}-${randomUUID()}@cin.ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'sem-login',
        role: PapelUsuario.DOCENTE,
        professor: {
          create: {
            name: 'Docente dos códigos',
            department: 'Centro de Informática',
            signupStatus: SituacaoCadastro.APROVADO,
          },
        },
      },
    });
    userIds.push(user.id);
    return { email, userId: user.id };
  };

  const askCode = (email: string, role = 'docente') =>
    http().post('/auth/password-reset/code').send({ role, email });

  const codeFor = async (email: string) =>
    json<Sent>(await askCode(email).expect(200)).demoCode;

  const reset = async (email: string, code: string) =>
    await http().post('/auth/password-reset').send({
      role: 'docente',
      email,
      code,
      password: NEW_PASSWORD,
      confirm: NEW_PASSWORD,
    });

  const codesOf = (email: string) =>
    db.verificationCode.findMany({ where: { email } });

  beforeAll(async () => {
    previousExposeDemoCode = process.env.EXPOSE_DEMO_CODE;
    process.env.EXPOSE_DEMO_CODE = 'true';
    await start();
  });

  afterAll(async () => {
    await db.verificationCode.deleteMany({
      where: { email: { startsWith: PREFIX } },
    });
    await db.partner.deleteMany({ where: { name: { startsWith: PREFIX } } });
    await db.user.deleteMany({
      where: {
        OR: [{ id: { in: userIds } }, { email: { startsWith: PREFIX } }],
      },
    });
    await app.close();
    if (previousExposeDemoCode === undefined) {
      delete process.env.EXPOSE_DEMO_CODE;
    } else {
      process.env.EXPOSE_DEMO_CODE = previousExposeDemoCode;
    }
  });

  it('o código continua valendo depois de reiniciar a aplicação', async () => {
    const { email } = await teacher();
    const code = await codeFor(email);
    const [stored] = await codesOf(email);
    expect(JSON.stringify(stored)).not.toContain(`"${code}"`);

    await restart();

    expect((await reset(email, code)).status).toBe(204);
    expect(await codesOf(email)).toEqual([]);
  });

  it('5 erros bloqueiam o código mesmo depois de reiniciar', async () => {
    const { email } = await teacher();
    const code = await codeFor(email);
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await reset(email, wrongFor(code))).status).toBe(400);
    }

    await restart();

    const blocked = await reset(email, code);
    expect(blocked.status).toBe(400);
    expect(json<Failure>(blocked).message).toContain('Muitas tentativas.');
  });

  it('a tentativa fica contada quando o cadastro falha', async () => {
    const body = {
      email: `${PREFIX}-conta@ong.org`,
      password: 'senhaSegura123',
      name: `${PREFIX} ONG repetida`,
      type: 'ORGANIZACAO_SOCIAL_ONG',
      location: 'Recife',
      focalName: 'Ana Souza',
      focalRole: 'Coordenadora',
      classLimit: 3,
      acceptedTermsVersion: TERMS_VERSION,
    };
    const sent = await http()
      .post('/auth/register/partner/code')
      .send(body)
      .expect(200);

    await http()
      .post('/auth/register/partner')
      .send({ ...body, code: wrongFor(json<Sent>(sent).demoCode) })
      .expect(400);

    expect(await codesOf(body.email)).toMatchObject([{ attempts: 1 }]);
  });

  it('dois usos simultâneos do mesmo código só passam uma vez', async () => {
    const { email } = await teacher();
    const code = await codeFor(email);

    const responses = await raceAgainst(
      `${LOCK_CODES} FOR UPDATE`,
      [email],
      [() => reset(email, code), () => reset(email, code)],
    );

    expect(responses.map((response) => response.status).sort()).toEqual([
      204, 400,
    ]);
    const refused = responses.find((response) => response.status === 400);
    expect(json<Failure>(refused!).message).toBe(ASK_FIRST);
  });

  it('dois primeiros envios simultâneos: um envia e o outro espera', async () => {
    const { email } = await teacher();

    const responses = await Promise.all([askCode(email), askCode(email)]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
    const refused = responses.find((response) => response.status === 400);
    expect(json<Failure>(refused!).message).toMatch(/^Espere \d+ segundos/);
    expect(await codesOf(email)).toHaveLength(1);
  });

  it('dois reenvios simultâneos: um envia e o outro espera', async () => {
    const { email } = await teacher();
    await codeFor(email);
    await db.verificationCode.updateMany({
      where: { email },
      data: { sentAt: new Date(Date.now() - 60_000) },
    });

    const responses = await raceAgainst(
      `${LOCK_CODES} FOR UPDATE`,
      [email],
      [async () => await askCode(email), async () => await askCode(email)],
    );

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
  });

  it('excluir a conta do docente apaga os códigos dele', async () => {
    const { email, userId } = await teacher();
    await codeFor(email);
    const token = app
      .get(JwtService)
      .sign({ sub: String(userId), email, role: 'PROFESSOR' });

    await http()
      .post('/account/me/delete')
      .set('Authorization', `Bearer ${token}`)
      .send({ typedEmail: email })
      .expect(204);

    expect(await codesOf(email)).toEqual([]);
  });

  it('excluir a conta da organização apaga os códigos dela', async () => {
    const body = {
      email: `${PREFIX}-sai@ong.org`,
      password: 'senhaSegura123',
      name: `${PREFIX} ONG que sai`,
      type: 'ORGANIZACAO_SOCIAL_ONG',
      location: 'Recife',
      focalName: 'Ana Souza',
      focalRole: 'Coordenadora',
      classLimit: 3,
      acceptedTermsVersion: TERMS_VERSION,
    };
    const sent = await http()
      .post('/auth/register/partner/code')
      .send(body)
      .expect(200);
    const created = await http()
      .post('/auth/register/partner')
      .send({ ...body, code: json<Sent>(sent).demoCode })
      .expect(201);
    await askCode(body.email, 'organizacao').expect(200);

    await http()
      .post('/org-portal/account/delete')
      .set(
        'Authorization',
        `Bearer ${json<{ accessToken: string }>(created).accessToken}`,
      )
      .send({ typedEmail: body.email })
      .expect(204);

    expect(await codesOf(body.email)).toEqual([]);
  });
});
