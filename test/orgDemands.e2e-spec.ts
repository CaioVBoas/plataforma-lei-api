import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EtapaSubmissao,
  PapelUsuario,
  Prisma,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { CONSENT_REQUIRED } from './../src/modules/demands/consent';
import { TriageQueue } from './../src/modules/triage/triageQueue.service';
import { raceAgainst } from './support/raceAgainst';

const LOCK_DEMAND = 'SELECT id FROM demands WHERE id = $1 FOR UPDATE';
const LOCK_PARTNER = 'SELECT id FROM partners WHERE id = $1 FOR UPDATE';

const answers = {
  description: 'Os pacientes esperam meses. Ninguém avisa.',
  affectedPublic: 'Pacientes do interior',
  expectedOutcome: 'Um aviso na véspera',
  offers: ['Conversa com a equipe'],
};

interface Organization {
  id: number;
  token: string;
}

describe('Envio de demanda pela organização (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let jwt: JwtService;
  let org: Organization;
  const partnerIds: number[] = [];
  const userIds: number[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    // A triagem tem o próprio e2e; aqui ela disputaria as travas
    jest.spyOn(app.get(TriageQueue), 'wake').mockReturnValue();
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
    jwt = app.get(JwtService);
  });

  beforeEach(async () => {
    org = await createOrganization();
  });

  afterAll(async () => {
    await db.demand.deleteMany({ where: { partnerId: { in: partnerIds } } });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  async function createOrganization(): Promise<Organization> {
    const email = `${randomUUID()}@ong.org`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.PARCEIRO,
        partner: {
          create: {
            name: `ONG ${email}`,
            type: TipoParceiro.EMPRESA,
            classLimit: 3,
          },
        },
      },
      include: { partner: true },
    });
    userIds.push(user.id);
    partnerIds.push(user.partner!.id);
    const token = jwt.sign({
      sub: String(user.id),
      email,
      role: Role.ORGANIZATION,
    });
    return { id: user.partner!.id, token };
  }

  async function createDemand(
    data: Partial<Prisma.DemandUncheckedCreateInput>,
  ): Promise<number> {
    const { id } = await db.demand.create({
      data: {
        partnerId: org.id,
        title: '',
        problem: '',
        description: answers.description,
        affectedAudience: answers.affectedPublic,
        expectedOutcome: answers.expectedOutcome,
        offers: answers.offers,
        ...data,
      },
    });
    return id;
  }

  const createReturnedDemand = () =>
    createDemand({
      stage: EtapaSubmissao.AJUSTE_PEDIDO,
      reviewNote: 'Quantas pessoas são?',
    });

  // `.then` dispara o pedido na hora; o supertest só envia quando alguém espera.
  const send = (
    method: 'post' | 'delete',
    path: string,
    body?: object,
    sender = org,
  ) =>
    request(app.getHttpServer())
      [method](`/org-portal/demands/${path}`)
      .set('Authorization', `Bearer ${sender.token}`)
      .send(body)
      .then((response) => ({
        status: response.status,
        body: response.body as { id: string; message: string | string[] },
      }));

  const submit = (draft: object, sender = org) =>
    send('post', 'submit', { draft, consent: true }, sender);
  const demandCount = () => db.demand.count({ where: { partnerId: org.id } });

  describe('consentimento', () => {
    it.each([{}, { consent: false }, { consent: 'true' }])(
      'sem ele nada é enviado nem respondido (%j)',
      async (consent) => {
        const returned = await createReturnedDemand();

        const submission = await send('post', 'submit', {
          draft: answers,
          ...consent,
        });
        const answer = await send('post', `${returned}/triage-answer`, {
          answer: 'Trinta.',
          ...consent,
        });

        for (const { status, body } of [submission, answer]) {
          expect(status).toBe(400);
          expect(body.message).toContain(CONSENT_REQUIRED);
        }
        expect(
          await db.demand.findMany({ where: { partnerId: org.id } }),
        ).toEqual([
          expect.objectContaining({
            id: returned,
            stage: EtapaSubmissao.AJUSTE_PEDIDO,
            consentAt: null,
          }),
        ]);
      },
    );

    it('fica gravado junto do envio', async () => {
      const { status, body } = await submit(answers);

      expect(status).toBe(201);
      const demand = await db.demand.findUniqueOrThrow({
        where: { id: Number(body.id) },
      });
      expect(demand.consentAt).toEqual(expect.any(Date));
      expect(demand.submittedAt).toEqual(demand.consentAt);
      expect(demand.consentVersion).toBeTruthy();
    });
  });

  describe('envio repetido de uma demanda nova', () => {
    const minutesAgo = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000);

    it('dois envios ao mesmo tempo criam uma demanda só', async () => {
      const responses = await raceAgainst(
        LOCK_PARTNER,
        [org.id],
        [() => submit(answers), () => submit(answers)],
      );

      expect(responses.map(({ status }) => status)).toEqual([201, 201]);
      expect(responses[0].body.id).toBe(responses[1].body.id);
      expect(await demandCount()).toBe(1);
    });

    it.each([
      EtapaSubmissao.PUBLICADA,
      EtapaSubmissao.EM_TRIAGEM,
      EtapaSubmissao.AJUSTE_PEDIDO,
    ])('devolve a que já existe, em %s', async (stage) => {
      const sent = await createDemand({ stage, submittedAt: minutesAgo(9) });

      expect((await submit(answers)).body.id).toBe(String(sent));
      expect(await demandCount()).toBe(1);
    });

    it.each([
      ['passaram dez minutos', {}, 11],
      ['muda o que acontece hoje', { description: 'Outro problema.' }, 1],
      ['muda quem sofre', { affectedPublic: 'Alunos' }, 1],
      ['muda o que ajudaria', { expectedOutcome: 'Um painel' }, 1],
      ['muda o que oferece', { offers: ['Dados'] }, 1],
    ])('cria outra quando %s', async (_, change, minutes) => {
      const sent = await createDemand({ submittedAt: minutesAgo(minutes) });

      const { status, body } = await submit({ ...answers, ...change });

      expect(status).toBe(201);
      expect(body.id).not.toBe(String(sent));
      expect(await demandCount()).toBe(2);
    });

    it('não confunde com a de outra organização', async () => {
      const sent = await createDemand({ submittedAt: minutesAgo(1) });

      const { body } = await submit(answers, await createOrganization());

      expect(body.id).not.toBe(String(sent));
    });

    it.each(['affectedPublic', 'expectedOutcome', 'offers'])(
      'sem %s, diz o que falta em vez de devolver a anterior',
      async (field) => {
        await createDemand({ submittedAt: minutesAgo(1) });

        const { status, body } = await submit({
          ...answers,
          [field]: undefined,
        });

        expect(status).toBe(400);
        expect(body.message).toMatch(/^Falta preencher: /);
        expect(await demandCount()).toBe(1);
      },
    );
  });

  describe('sem limite de turmas', () => {
    const REFUSAL =
      'Definam com quantas turmas querem trabalhar ao mesmo tempo antes de enviar a demanda.';
    const setLimit = (classLimit: number | null) =>
      db.partner.update({ where: { id: org.id }, data: { classLimit } });
    const demands = () =>
      db.demand.findMany({
        where: { partnerId: org.id },
        include: { triageJob: true },
      });

    beforeEach(() => setLimit(null));

    it('recusa demanda nova sem gravar nada', async () => {
      const { status, body } = await submit(answers);

      expect(status).toBe(422);
      expect(body.message).toBe(REFUSAL);
      expect(await demands()).toEqual([]);
    });

    it('recusa o rascunho e o deixa como estava', async () => {
      const demandId = await createDemand({ stage: EtapaSubmissao.RASCUNHO });

      const { status } = await send('post', 'submit', {
        id: String(demandId),
        draft: { description: 'Outro texto.' },
        consent: true,
      });

      expect(status).toBe(422);
      expect(await demands()).toEqual([
        expect.objectContaining({
          stage: EtapaSubmissao.RASCUNHO,
          description: answers.description,
          consentAt: null,
          triageJob: null,
        }),
      ]);
    });

    it('lê o limite gravado enquanto o envio esperava a trava', async () => {
      await setLimit(3);

      const [response] = await raceAgainst(
        'UPDATE partners SET "classLimit" = NULL WHERE id = $1',
        [org.id],
        [() => submit(answers)],
      );

      expect(response.status).toBe(422);
      expect(await demandCount()).toBe(0);
    });

    it('devolve o reenvio igual de uma demanda já aceita', async () => {
      const sent = await createDemand({
        stage: EtapaSubmissao.EM_TRIAGEM,
        submittedAt: new Date(),
      });

      const { status, body } = await submit(answers);

      expect(status).toBe(201);
      expect(body.id).toBe(String(sent));
    });

    it('continua guardando rascunho', async () => {
      const { status } = await send('post', 'draft', { draft: answers });

      expect(status).toBe(201);
    });

    it('continua aceitando resposta à triagem', async () => {
      const demandId = await createReturnedDemand();

      const { status } = await send('post', `${demandId}/triage-answer`, {
        answer: 'Trinta.',
        consent: true,
      });

      expect(status).toBe(201);
    });

    it('não mexe na demanda já publicada', async () => {
      const demandId = await createDemand({ stage: EtapaSubmissao.PUBLICADA });

      const { status } = await request(app.getHttpServer())
        .get(`/org-portal/demands/${demandId}`)
        .set('Authorization', `Bearer ${org.token}`);

      expect(status).toBe(200);
    });
  });

  it('de duas respostas simultâneas à triagem, guarda só a primeira', async () => {
    const demandId = await createReturnedDemand();
    const reply = (answer: string) => () =>
      send('post', `${demandId}/triage-answer`, { answer, consent: true });

    const responses = await raceAgainst(
      LOCK_DEMAND,
      [demandId],
      [reply('Trinta.'), reply('Quarenta.')],
    );

    expect(responses.map(({ status }) => status)).toEqual([201, 400]);
    expect(await db.triageAnswer.findMany({ where: { demandId } })).toEqual([
      expect.objectContaining({
        question: 'Quantas pessoas são?',
        answer: 'Trinta.',
      }),
    ]);
  });

  it('com duas perguntas em aberto, a resposta vai para a mais nova', async () => {
    const demandId = await createReturnedDemand();
    await db.triageAnswer.create({
      data: { demandId, question: 'Quem cuida?' },
    });
    await db.triageAnswer.create({
      data: { demandId, question: 'Quantas pessoas são?' },
    });

    const { status } = await send('post', `${demandId}/triage-answer`, {
      answer: 'Trinta.',
      consent: true,
    });

    expect(status).toBe(201);
    expect(
      await db.triageAnswer.findMany({
        where: { demandId },
        orderBy: { id: 'asc' },
      }),
    ).toEqual([
      expect.objectContaining({ question: 'Quem cuida?', answer: null }),
      expect.objectContaining({
        question: 'Quantas pessoas são?',
        answer: 'Trinta.',
      }),
    ]);
  });

  it('não apaga o rascunho que foi enviado durante a exclusão', async () => {
    const demandId = await createDemand({ stage: EtapaSubmissao.RASCUNHO });

    const [response] = await raceAgainst(
      `UPDATE demands SET stage = 'PUBLICADA' WHERE id = $1`,
      [demandId],
      [() => send('delete', `draft/${demandId}`)],
    );

    expect(response.status).toBe(400);
    expect(await demandCount()).toBe(1);
  });

  it('trata campo nulo no rascunho como ausente', async () => {
    const { status } = await send('post', 'draft', {
      draft: { ...answers, skills: null, constraints: null, offers: null },
    });

    expect(status).toBe(201);
  });
});
