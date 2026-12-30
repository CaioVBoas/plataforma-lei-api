import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TipoParceiro } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { PrismaService } from './../src/database/prisma.service';
import { EmailSender } from './../src/modules/notifications/emailSender';
import { TERMS_VERSION } from './../src/modules/terms/terms';
import { raceAgainst } from './support/raceAgainst';

const MARK = randomUUID().slice(0, 8);
const NAME_TAKEN =
  'Já existe um cadastro com o nome desta organização. Fale com o L.E.I.';

interface Reply {
  status: number;
  body: { message?: unknown; demoCode?: string };
}

describe('Cadastro da organização (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  const emails: string[] = [];
  let previousExposeDemoCode: string | undefined;

  beforeAll(async () => {
    previousExposeDemoCode = process.env.EXPOSE_DEMO_CODE;
    process.env.EXPOSE_DEMO_CODE = 'true';

    const module = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(EmailSender)
      .useValue({ send: () => Promise.resolve() })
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
  });

  afterAll(async () => {
    await db.partner.deleteMany({
      where: { user: { email: { in: emails } } },
    });
    await db.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
    if (previousExposeDemoCode === undefined) {
      delete process.env.EXPOSE_DEMO_CODE;
    } else {
      process.env.EXPOSE_DEMO_CODE = previousExposeDemoCode;
    }
  });

  const form = (name: string, change: object = {}) => {
    const email = `${randomUUID()}@ong.org`;
    emails.push(email);
    return {
      email,
      password: 'senhaSegura123',
      name,
      type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      location: 'Recife',
      focalName: 'Ana Souza',
      focalRole: 'Coordenadora',
      acceptedTermsVersion: TERMS_VERSION,
      classLimit: 3,
      ...change,
    };
  };

  const post = async (path: string, body: object): Promise<Reply> => {
    const response = await request(app.getHttpServer()).post(path).send(body);
    return { status: response.status, body: response.body as Reply['body'] };
  };
  const askCode = (body: object) => post('/auth/register/partner/code', body);

  /** Pede o código e devolve o envio do cadastro, ainda não disparado. */
  const prepare = async (name: string) => {
    const body = form(name);
    const { body: sent } = await askCode(body);
    return () =>
      post('/auth/register/partner', { ...body, code: sent.demoCode });
  };

  const namesLike = async (suffix: string) => {
    const partners = await db.partner.findMany({
      where: { name: { endsWith: suffix } },
      select: { name: true },
    });
    return partners.map((partner) => partner.name);
  };

  it.each([
    ['name', 'O nome é obrigatório.'],
    ['location', 'Informe onde a organização fica.'],
    ['focalName', 'Informe seu nome.'],
    ['focalRole', 'Informe seu cargo.'],
  ])('responde 400 a %s só com espaços', async (field, message) => {
    const body = form(`Em branco ${MARK}`, { [field]: '   ' });

    for (const path of [
      '/auth/register/partner/code',
      '/auth/register/partner',
    ]) {
      expect(await post(path, body)).toMatchObject({
        status: 400,
        body: { message: [message] },
      });
    }
    expect(await db.user.count({ where: { email: body.email } })).toBe(0);
  });

  it('só um de três cadastros simultâneos com nomes quase iguais passa', async () => {
    const signups = [
      await prepare(`Associação Mar ${MARK}`),
      await prepare(`Associacao  Mar ${MARK}`),
      await prepare(` ASSOCIAÇÃO MAR ${MARK} `),
    ];

    const replies = await raceAgainst(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      [`associacao mar ${MARK}`],
      signups,
    );

    expect(replies.map((reply) => reply.status).sort()).toEqual([
      201, 409, 409,
    ]);
    expect(await namesLike(MARK)).toEqual([`Associação Mar ${MARK}`]);
  });

  it('grava espaços simples e preserva acentos, e recusa o nome sem eles', async () => {
    const suffix = `Sertão ${MARK}`;
    const signup = await prepare(`  Rede   do  ${suffix} `);
    expect((await signup()).status).toBe(201);

    expect(await namesLike(suffix)).toEqual([`Rede do ${suffix}`]);
    const again = await askCode(form(`REDE DO SERTAO ${MARK}`));
    expect(again).toMatchObject({ status: 409, body: { message: NAME_TAKEN } });
  });
});
