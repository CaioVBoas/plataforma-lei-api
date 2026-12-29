import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  EtapaProjeto,
  EtapaSubmissao,
  PapelUsuario,
  Prisma,
  PrismaClient,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { createDeletedEmail } from './../src/common/utils/deletedAccount';
import { recifeDay } from './../src/common/utils/recifeDay';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { NoticeDispatcher } from './../src/modules/notices/noticeDispatcher.service';
import { Notices } from './../src/modules/notices/notices.service';
import {
  EmailSender,
  SendMailOptions,
} from './../src/modules/notifications/emailSender';
import { lockOrganizations } from './../src/modules/projects/projects.locks';
import { raceAgainst } from './support/raceAgainst';

const SEMESTER = `e2e-${randomUUID()}`;
const DAY_MS = 86_400_000;
const days = (n: number) => new Date(Date.now() + n * DAY_MS);
/** Vencimento gravado como o calendário: o dia de Recife, à meia-noite UTC. */
const dueIn = (n: number) => new Date(`${recifeDay(days(n))}T00:00:00Z`);

// Só com o e-mail ligado a fila existe. O remetente abaixo é falso e o servidor
// não resolve: nada sai da máquina.
process.env.MAIL_ENABLED = 'true';
process.env.SMTP_HOST = 'smtp.invalid';
process.env.MAIL_FROM = 'teste@plei.invalid';
process.env.FRONTEND_URL = 'http://plei.invalid';

interface Account {
  id: number;
  userId: number;
  token: string;
  email: string;
}

describe('E-mails de aviso (Postgres real, remetente falso)', () => {
  const sent: SendMailOptions[] = [];
  let failing = false;
  let whileSending: (() => Promise<unknown>) | undefined;
  const sender: EmailSender = {
    async send(mail) {
      await whileSending?.();
      if (failing) throw new Error('SMTP fora do ar');
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push(mail);
    },
  };

  let app: INestApplication<App>;
  let db: PrismaService;
  let notices: Notices;
  let jwt: JwtService;
  const partnerIds: number[] = [];
  const userIds: number[] = [];

  /** Um segundo processo: outro dispatcher, com as próprias conexões. */
  let otherDb: PrismaClient;
  let other: NoticeDispatcher;

  const dispatcher = () => app.get(NoticeDispatcher);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmailSender)
      .useValue(sender)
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
    notices = app.get(Notices);
    jwt = app.get(JwtService);
    otherDb = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
    });
    other = new NoticeDispatcher(
      otherDb as PrismaService,
      sender,
      notices,
      app.get(ConfigService),
    );
    await db.academicCalendar.create({
      data: {
        semester: SEMESTER,
        startsAt: days(-30),
        linkDeadline: days(30),
        midtermAt: days(40),
        finalAt: days(80),
        endsAt: days(90),
      },
    });
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });
    sent.length = 0;
    failing = false;
    whileSending = undefined;
  });

  afterAll(async () => {
    const demand = { partnerId: { in: partnerIds } };
    await db.project.deleteMany({ where: { demand } });
    await db.demand.deleteMany({ where: demand });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.academicCalendar.deleteMany({ where: { semester: SEMESTER } });
    await otherDb.$disconnect();
    await app.close();
  });

  const account = (
    userId: number,
    id: number,
    email: string,
    role: Role,
  ): Account => {
    userIds.push(userId);
    return {
      id,
      userId,
      email,
      token: jwt.sign({ sub: String(userId), email, role }),
    };
  };

  async function createProfessor() {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.DOCENTE,
        professor: {
          create: {
            signupStatus: 'APROVADO',
            name: 'Aurora',
            phone: '81999990000',
          },
        },
      },
      include: { professor: true },
    });
    return account(user.id, user.professor!.id, email, Role.PROFESSOR);
  }

  async function createOrganization(classLimit: number | null) {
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
            focalName: 'Olga',
            phone: '81988880000',
            classLimit,
          },
        },
      },
      include: { partner: true },
    });
    partnerIds.push(user.partner!.id);
    return account(user.id, user.partner!.id, email, Role.ORGANIZATION);
  }

  const createDemand = async (organization: Account) =>
    (
      await db.demand.create({
        data: {
          partnerId: organization.id,
          title: 'Fila da <escola>',
          problem: 'p',
          description: 'd',
          affectedAudience: 'a',
          stage: EtapaSubmissao.PUBLICADA,
        },
      })
    ).id;

  const createCourse = async (professor: Account) =>
    (
      await db.course.create({
        data: {
          professorId: professor.id,
          name: 'Turma',
          code: randomUUID(),
          semester: SEMESTER,
          enrolledStudents: 30,
        },
      })
    ).id;

  const send = (
    method: 'post' | 'patch' | 'delete',
    path: string,
    who: Account,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .auth(who.token, { type: 'bearer' })
      .send(body);

  async function propose(professor: Account, demandId: number) {
    const courseId = await createCourse(professor);
    const response = await send('post', '/projects/proposals', professor, {
      demandId,
      courseId,
    }).expect(201);
    return Number((response.body as { id: number }).id);
  }

  async function scenario(classLimit: number | null = 1) {
    const professor = await createProfessor();
    const organization = await createOrganization(classLimit);
    const demandId = await createDemand(organization);
    return { professor, organization, demandId };
  }

  const accept = (organization: Account, id: number) =>
    send('post', `/org-portal/proposals/${id}/accept`, organization);

  const queued = async (who: Account) =>
    (
      await db.emailNotice.findMany({
        where: { userId: who.userId },
        orderBy: { id: 'asc' },
      })
    ).map(({ kind }) => kind);

  const mailsTo = (who: Account) => sent.filter(({ to }) => to === who.email);

  it('avisa o outro lado em cada passo, sem telefone nem e-mail alheio', async () => {
    const { professor, organization, demandId } = await scenario();
    const id = await propose(professor, demandId);
    await send('post', `/demands/${demandId}/questions`, professor, {
      text: 'Qual é o formato dos dados?',
    }).expect(201);
    const { id: questionId } = await db.demandQuestion.findFirstOrThrow({
      where: { demandId },
    });
    const answer = () =>
      send(
        'post',
        `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
        organization,
        { text: 'Planilhas.' },
      ).expect(201);
    await answer();
    await answer();
    await accept(organization, id).expect(200);
    await send('post', `/org-portal/projects/${id}/withdraw`, organization, {
      reason: 'Mudou a <equipe>',
    }).expect(200);

    expect(await queued(organization)).toEqual([
      'proposal_received',
      'question_asked',
    ]);
    expect(await queued(professor)).toEqual([
      'question_answered',
      'proposal_accepted',
      'withdrawn_by_organization',
    ]);

    await dispatcher().sendPending();

    // A proposta já foi respondida: só a pergunta ainda interessa.
    const [question] = mailsTo(organization);
    expect(mailsTo(organization)).toHaveLength(1);
    expect(question.text).toContain(
      `/organizacao/demandas/${demandId}?aba=perguntas`,
    );
    expect(mailsTo(professor)[0].text).toContain(
      `/cardapio/${demandId}?aba=perguntas`,
    );
    expect(mailsTo(professor)).toHaveLength(3);
    for (const { subject, html, text } of sent) {
      const content = `${subject}\n${html}\n${text}`;
      expect(content).not.toMatch(/81999990000|81988880000|@ufpe|@ong\.org/);
      expect(content).not.toMatch(/[—–]/);
      expect(html).not.toMatch(/<escola>|<equipe>/);
    }
    const last = mailsTo(professor)[2];
    expect(last.html).toContain('Mudou a &lt;equipe&gt;');
    expect(last.text).toContain(`http://plei.invalid/projetos/${id}`);
  });

  it('avisa a organização da desistência do docente', async () => {
    const { professor, organization, demandId } = await scenario();
    const id = await propose(professor, demandId);

    await send('delete', `/projects/${id}/withdraw`, professor).expect(204);

    expect(await queued(organization)).toEqual([
      'proposal_received',
      'withdrawn_by_teacher',
    ]);
  });

  it('não enfileira nada quando a ação é desfeita', async () => {
    const { professor, organization, demandId } = await scenario();
    const other = await createProfessor();
    const first = await propose(professor, demandId);
    const second = await propose(other, demandId);
    await accept(organization, first).expect(200);

    await accept(organization, second).expect(422);

    expect(await queued(other)).toEqual([]);
  });

  it('avisa quem pediu "Avise-me" quando a recusa não muda nada e a desistência abre lugar', async () => {
    const { professor, organization, demandId } = await scenario();
    const watcher = await createProfessor();
    const pending = await createProfessor();
    const refused = await propose(pending, demandId);
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await send('post', `/demands/${demandId}/watch`, watcher).expect(201);

    await send(
      'post',
      `/org-portal/proposals/${refused}/refuse`,
      organization,
    ).expect(200);
    expect(await queued(watcher)).toEqual([]);

    await send('delete', `/projects/${id}/withdraw`, professor).expect(204);
    expect(await queued(watcher)).toEqual(['seat_opened']);
  });

  it('avisa quando definir o limite ou excluir a conta abre lugar', async () => {
    const unlimited = await scenario(null);
    const watcher = await createProfessor();
    const id = await propose(unlimited.professor, unlimited.demandId);
    await accept(unlimited.organization, id).expect(200);
    await send('post', `/demands/${unlimited.demandId}/watch`, watcher).expect(
      201,
    );

    await send(
      'post',
      '/org-portal/account/class-limit',
      unlimited.organization,
      { classLimit: 2 },
    ).expect(204);
    expect(await queued(watcher)).toEqual(['seat_opened']);

    const full = await scenario();
    const other = await createProfessor();
    await accept(
      full.organization,
      await propose(full.professor, full.demandId),
    ).expect(200);
    await send('post', `/demands/${full.demandId}/watch`, other).expect(201);

    await send('post', '/account/me/delete', full.professor, {
      typedEmail: full.professor.email,
    }).expect(204);
    expect(await queued(other)).toEqual(['seat_opened']);
    // A conta excluída leva os próprios avisos.
    expect(await queued(full.professor)).toEqual([]);
  });

  it('falha no envio não afeta a ação e é tentada de novo mais tarde', async () => {
    const { professor, organization, demandId } = await scenario();
    failing = true;
    await propose(professor, demandId);
    const start = new Date();

    await dispatcher().sendPending();

    const row = await db.emailNotice.findFirstOrThrow({
      where: { userId: organization.userId },
    });
    expect(row).toMatchObject({ attempts: 1, sentAt: null, failedAt: null });
    expect(row.nextAttemptAt.getTime() - start.getTime()).toBeGreaterThan(
      59_000,
    );

    failing = false;
    await dispatcher().sendPending();
    expect(sent).toHaveLength(0);
    await dispatcher().sendPending(() => new Date(Date.now() + 61_000));
    expect(sent).toHaveLength(1);
  });

  it('dois processos ao mesmo tempo mandam cada aviso uma vez só', async () => {
    const organizations = await Promise.all(
      Array.from({ length: 40 }, () => createOrganization(1)),
    );
    await db.emailNotice.createMany({
      data: organizations.map(({ userId }) => ({
        kind: 'proposal_received',
        userId,
        dedupeKey: randomUUID(),
        payload: { title: 'Demanda', path: '/organizacao/demandas/1' },
      })),
    });
    const claims = [db, otherDb].map((client) =>
      jest.spyOn(client, '$queryRaw'),
    );

    await Promise.all([dispatcher().sendPending(), other.sendPending()]);

    expect(sent.map(({ to }) => to).sort()).toEqual(
      organizations.map(({ email }) => email).sort(),
    );
    // Os dois trabalharam ao mesmo tempo.
    for (const spy of claims) expect(spy.mock.calls.length).toBeGreaterThan(5);
  });

  it('avisa etapa vencida uma vez, e só de proposta aceita e projeto aberto', async () => {
    const late = async (projectId: number) =>
      db.projectMilestone.updateMany({
        where: { projectId, step: EtapaProjeto.PLANO },
        data: { dueAt: dueIn(-1) },
      });
    const open = await scenario();
    const openId = await propose(open.professor, open.demandId);
    await accept(open.organization, openId).expect(200);
    await late(openId);

    // Projetos que não podem avisar, cada um com a etapa vencida.
    const others = [];
    for (const end of ['refuse', 'withdraw', 'close'] as const) {
      const { professor, organization, demandId } = await scenario();
      const id = await propose(professor, demandId);
      if (end === 'refuse') {
        await send(
          'post',
          `/org-portal/proposals/${id}/refuse`,
          organization,
        ).expect(200);
      } else {
        await accept(organization, id).expect(200);
      }
      if (end === 'withdraw') {
        await send('delete', `/projects/${id}/withdraw`, professor).expect(204);
      }
      if (end === 'close') {
        await db.project.update({
          where: { id },
          data: { stage: 'REGISTRADA' },
        });
        await db.projectMilestone.updateMany({
          where: { projectId: id, step: EtapaProjeto.ENCERRAMENTO },
          data: { doneAt: new Date() },
        });
      }
      await late(id);
      others.push(professor);
    }
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });

    await Promise.all([
      notices.overdueSteps(db, new Date()),
      notices.overdueSteps(otherDb, new Date()),
    ]);
    await notices.overdueSteps(db, new Date());

    expect(await queued(open.professor)).toEqual(['step_overdue']);
    const [year, month, day] = dueIn(-1).toISOString().slice(0, 10).split('-');
    const { payload } = await db.emailNotice.findFirstOrThrow({
      where: { userId: open.professor.userId },
    });
    expect(payload).toMatchObject({ due: `${day}/${month}/${year}` });
    for (const professor of others) {
      expect(await queued(professor)).toEqual([]);
    }

    // Desistiu antes de o aviso sair: ele não vai.
    await send('delete', `/projects/${openId}/withdraw`, open.professor).expect(
      204,
    );
    await dispatcher().sendPending();
    expect(mailsTo(open.professor)).toEqual([]);
  });

  async function ask(professor: Account, demandId: number) {
    await send('post', `/demands/${demandId}/questions`, professor, {
      text: 'Formato?',
    }).expect(201);
    return (await db.demandQuestion.findFirstOrThrow({ where: { demandId } }))
      .id;
  }

  it('não aceita pergunta de demanda que saiu da publicação enquanto a organização era travada', async () => {
    const { professor, organization, demandId } = await scenario();

    const [response] = await raceAgainst<{ status: number }>(
      `UPDATE demands SET stage = $2 WHERE id = $3
         AND EXISTS (SELECT 1 FROM partners WHERE id = $1 FOR UPDATE)`,
      [organization.id, EtapaSubmissao.RASCUNHO, demandId],
      [
        async () =>
          send('post', `/demands/${demandId}/questions`, professor, {
            text: 'Formato?',
          }),
      ],
    );

    expect(response.status).toBe(404);
    expect(await db.demandQuestion.count({ where: { demandId } })).toBe(0);
  });

  const deleteAccount = (professor: Account) =>
    send('post', '/account/me/delete', professor, {
      typedEmail: professor.email,
    }).expect(204);

  it('avisa a cada resposta nova, mesmo com um texto já usado', async () => {
    const { professor, organization, demandId } = await scenario();
    const questionId = await ask(professor, demandId);

    for (const text of ['Sim.', 'Sim.', 'Não.', 'Sim.']) {
      await send(
        'post',
        `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
        organization,
        { text },
      ).expect(201);
    }

    expect(await queued(professor)).toHaveLength(3);
  });

  it('docente sai: a proposta fica como desistência e a organização é avisada', async () => {
    const negotiating = await scenario();
    const acceptedId = await propose(
      negotiating.professor,
      negotiating.demandId,
    );
    await accept(negotiating.organization, acceptedId).expect(200);
    const waiting = await scenario();
    const sentId = await propose(waiting.professor, waiting.demandId);

    await deleteAccount(negotiating.professor);
    await deleteAccount(waiting.professor);

    for (const id of [acceptedId, sentId]) {
      expect(
        await db.project.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ stage: 'DESISTIDA', endedBy: 'DOCENTE' });
    }
    await dispatcher().sendPending();
    for (const { organization } of [negotiating, waiting]) {
      expect(mailsTo(organization).map((m) => m.subject)).toEqual([
        'Um docente desistiu da proposta',
      ]);
    }
    expect(mailsTo(negotiating.professor)).toEqual([]);
    expect(await queued(negotiating.professor)).toEqual([]);
    expect(await queued(waiting.professor)).toEqual([]);
  });

  const deleteOrganization = (organization: Account) =>
    send('post', '/org-portal/account/delete', organization, {
      typedEmail: organization.email,
    });

  /** Uma proposta enviada com co-docente, uma em negociação e uma registrada. */
  async function linkedScenario() {
    const { professor, organization, demandId } = await scenario(3);
    const [coTeacher, negotiating, registered] = await Promise.all(
      Array.from({ length: 3 }, createProfessor),
    );
    const sentId = await propose(professor, demandId);
    const negotiatingId = await propose(negotiating, demandId);
    await accept(organization, negotiatingId).expect(200);
    const registeredId = await propose(registered, demandId);
    await accept(organization, registeredId).expect(200);
    await db.project.update({
      where: { id: registeredId },
      data: { stage: 'REGISTRADA' },
    });
    for (const id of [sentId, registeredId]) {
      const { courseId } = await db.project.findUniqueOrThrow({
        where: { id },
      });
      await db.courseProfessor.create({
        data: { courseId, professorId: coTeacher.id },
      });
    }
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });
    return {
      organization,
      professor,
      coTeacher,
      negotiating,
      registered,
      sentId,
      negotiatingId,
      registeredId,
    };
  }

  const textsTo = (who: Account) => mailsTo(who).map((m) => m.text);

  it('organização sai: cada turma ligada a ela recebe o aviso certo, uma vez', async () => {
    const s = await linkedScenario();

    await deleteOrganization(s.organization).expect(204);

    expect(await queued(s.organization)).toEqual([]);
    expect(await queued(s.professor)).toEqual(['organization_left']);
    expect(await queued(s.coTeacher)).toEqual([
      'organization_left',
      'organization_left_project',
    ]);
    expect(await queued(s.negotiating)).toEqual(['organization_left_project']);
    expect(await queued(s.registered)).toEqual(['organization_left_project']);

    await dispatcher().sendPending();

    expect(textsTo(s.negotiating)).toEqual([
      expect.stringContaining('O trabalho com a sua turma pode continuar'),
    ]);
    expect(textsTo(s.negotiating)[0]).toContain(
      `http://plei.invalid/projetos/${s.negotiatingId}`,
    );
    expect(textsTo(s.registered)).toEqual([
      expect.stringContaining('O projeto continua com a sua turma'),
    ]);
    expect(textsTo(s.registered)[0]).toContain(
      `http://plei.invalid/projetos/${s.registeredId}`,
    );
    expect(sent).toHaveLength(5);
  });

  it('avisa que a organização saiu mesmo se o projeto foi registrado antes do envio', async () => {
    const s = await linkedScenario();
    await deleteOrganization(s.organization).expect(204);
    await db.project.update({
      where: { id: s.negotiatingId },
      data: { stage: 'REGISTRADA' },
    });

    await dispatcher().sendPending();

    expect(mailsTo(s.negotiating)).toHaveLength(1);
  });

  it('não envia o aviso da organização que saiu se o projeto acabou antes do envio', async () => {
    const s = await linkedScenario();
    await deleteOrganization(s.organization).expect(204);

    await send(
      'delete',
      `/projects/${s.negotiatingId}/withdraw`,
      s.negotiating,
    ).expect(204);
    await db.projectMilestone.updateMany({
      where: { projectId: s.registeredId, step: EtapaProjeto.ENCERRAMENTO },
      data: { doneAt: new Date() },
    });
    await dispatcher().sendPending();

    expect(mailsTo(s.negotiating)).toEqual([]);
    expect(mailsTo(s.registered)).toEqual([]);
  });

  async function registeredScenario() {
    const { professor, organization, demandId } = await scenario();
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await db.project.update({ where: { id }, data: { stage: 'REGISTRADA' } });
    return { professor, organization, demandId, id };
  }

  it('docente sai de projeto registrado: avisa a organização e quem pediu "Avise-me"', async () => {
    const { professor, organization, demandId } = await registeredScenario();
    const watcher = await createProfessor();
    await send('post', `/demands/${demandId}/watch`, watcher).expect(201);
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });

    await deleteAccount(professor);

    expect(await queued(organization)).toEqual(['project_paused']);
    expect(await queued(watcher)).toEqual(['seat_opened']);
    await dispatcher().sendPending();
    const [mail] = mailsTo(organization);
    expect(mail.subject).toBe('Um projeto de vocês foi pausado');
    expect(mail.text).toContain(
      `http://plei.invalid/organizacao/demandas/${demandId}`,
    );
  });

  it('docente sai depois da organização: o projeto pausa sem avisar ninguém', async () => {
    const { professor, organization, id } = await registeredScenario();
    await deleteOrganization(organization).expect(204);
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });

    await deleteAccount(professor);

    expect(await db.project.findUniqueOrThrow({ where: { id } })).toMatchObject(
      { pausedAt: expect.any(Date) as Date },
    );
    expect(
      await db.emailNotice.count({ where: { userId: { in: userIds } } }),
    ).toBe(0);
  });

  it('exclusão desfeita não deixa aviso nem encerra proposta', async () => {
    const leaving = await scenario();
    const teacherId = await propose(leaving.professor, leaving.demandId);
    const closing = await scenario();
    const organizationId = await propose(closing.professor, closing.demandId);
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });

    // Quebra depois de o aviso já ter entrado na transação.
    const seats = jest
      .spyOn(notices, 'seatsOpened')
      .mockRejectedValue(new Error('falha provocada'));
    const original = notices.project.bind(notices);
    const project = jest
      .spyOn(notices, 'project')
      .mockImplementation(async (...args) => {
        await original(...args);
        if (args[2] === 'organization_left') throw new Error('falha provocada');
      });
    await send('post', '/account/me/delete', leaving.professor, {
      typedEmail: leaving.professor.email,
    }).expect(500);
    await deleteOrganization(closing.organization).expect(500);
    expect(project.mock.calls.map((call) => call[2])).toEqual([
      'withdrawn_by_teacher',
      'organization_left',
    ]);
    seats.mockRestore();
    project.mockRestore();

    expect(await queued(leaving.organization)).toEqual([]);
    expect(await queued(closing.professor)).toEqual([]);
    for (const id of [teacherId, organizationId]) {
      expect(
        await db.project.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ stage: 'ENVIADA' });
    }
  });

  it('não enfileira nada para a conta anonimizada', async () => {
    const { professor, organization, demandId } = await scenario(2);
    const questionId = await ask(professor, demandId);
    await send(
      'post',
      `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
      organization,
      { text: 'Sim.' },
    ).expect(201);
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await db.project.update({ where: { id }, data: { stage: 'REGISTRADA' } });
    await db.projectMilestone.updateMany({
      where: { projectId: id, step: EtapaProjeto.PLANO },
      data: { dueAt: dueIn(-1) },
    });
    await deleteAccount(professor);

    await notices.overdueSteps(db, new Date());
    await send(
      'post',
      `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
      organization,
      { text: 'Não.' },
    ).expect(201);

    expect(await queued(professor)).toEqual([]);
  });

  /**
   * Faz `change` numa transação de outra conexão, que segura a organização, e
   * só confirma depois de `request` estar esperando por ela.
   */
  async function during(
    organization: Account,
    change: (tx: Prisma.TransactionClient) => Promise<void>,
    request: () => PromiseLike<{ status: number }>,
  ) {
    let response: Promise<{ status: number }> | undefined;
    await otherDb.$transaction(async (tx) => {
      await lockOrganizations(tx, [organization.id]);
      await change(tx);
      response = Promise.resolve(request());
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    return (await response!).status;
  }

  it('pergunta feita enquanto a organização sai é recusada, sem pergunta nem aviso', async () => {
    const { professor, organization, demandId } = await scenario();

    const status = await during(
      organization,
      async (tx) => {
        await tx.partner.update({
          where: { id: organization.id },
          data: { userId: null, accountDeletedAt: new Date() },
        });
        await tx.user.delete({ where: { id: organization.userId } });
      },
      () =>
        send('post', `/demands/${demandId}/questions`, professor, {
          text: 'Formato?',
        }).then((response) => response),
    );

    // Conferida depois da trava: a organização já saiu, então não há lugar
    expect(status).toBe(400);
    expect(await db.demandQuestion.count({ where: { demandId } })).toBe(0);
    expect(await queued(organization)).toEqual([]);
  });

  it('resposta dada enquanto o docente sai não deixa aviso para ele', async () => {
    const { professor, organization, demandId } = await scenario();
    const questionId = await ask(professor, demandId);

    const status = await during(
      organization,
      async (tx) => {
        await tx.user.update({
          where: { id: professor.userId },
          data: { email: createDeletedEmail() },
        });
      },
      () =>
        send(
          'post',
          `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
          organization,
          { text: 'Sim.' },
        ).then((response) => response),
    );

    expect(status).toBe(201);
    expect(await queued(professor)).toEqual([]);
  });

  it('limite definido enquanto uma turma desiste usa o que ficou gravado', async () => {
    const { professor, organization, demandId } = await scenario(null);
    const watcher = await createProfessor();
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await send('post', `/demands/${demandId}/watch`, watcher).expect(201);

    // O lugar abre antes do limite, que então não tem o que anunciar.
    const status = await during(
      organization,
      async (tx) => {
        await tx.project.update({
          where: { id },
          data: { stage: 'DESISTIDA' },
        });
      },
      () =>
        send('post', '/org-portal/account/class-limit', organization, {
          classLimit: 2,
        }).then((response) => response),
    );

    expect(status).toBe(204);
    expect(await queued(watcher)).toEqual([]);
  });

  it('confirma a entrega sem avisar ninguém', async () => {
    const { professor, organization, demandId } = await scenario();
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await db.project.update({ where: { id }, data: { stage: 'REGISTRADA' } });
    await db.projectMilestone.updateMany({
      where: { projectId: id, step: EtapaProjeto.ENCERRAMENTO },
      data: { doneAt: new Date() },
    });
    await db.emailNotice.deleteMany({ where: { userId: { in: userIds } } });

    await send(
      'post',
      `/org-portal/projects/${id}/confirm-delivery`,
      organization,
    ).expect(200);

    expect(await queued(professor)).toEqual([]);
    expect(await queued(organization)).toEqual([]);
  });

  it.each([
    ['o envio dá certo', false],
    ['o envio falha', true],
  ])(
    'conta excluída no meio de um envio em que %s não para a fila',
    async (_, fails) => {
      const leaving = await scenario();
      await propose(leaving.professor, leaving.demandId);
      const next = await scenario();
      await propose(next.professor, next.demandId);
      failing = fails;
      whileSending = async () => {
        whileSending = undefined;
        await deleteOrganization(leaving.organization).expect(204);
      };

      await dispatcher().sendPending();

      expect(await queued(leaving.organization)).toEqual([]);
      const [row] = await db.emailNotice.findMany({
        where: { userId: next.organization.userId },
      });
      expect(row.attempts).toBe(1);
    },
  );

  it('tira os avisos da conta anonimizada', async () => {
    const { professor, organization, demandId } = await scenario();
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await db.project.update({ where: { id }, data: { stage: 'REGISTRADA' } });

    await deleteAccount(professor);

    expect(await queued(professor)).toEqual([]);
  });

  it('apaga o que saiu ou falhou há mais de 30 dias', async () => {
    const organization = await createOrganization(1);
    const row = (name: string, data: object) => ({
      kind: name,
      userId: organization.userId,
      dedupeKey: randomUUID(),
      payload: {},
      ...data,
    });
    await db.emailNotice.createMany({
      data: [
        row('sent-old', { sentAt: days(-31) }),
        row('failed-old', { failedAt: days(-31) }),
        row('sent-recent', { sentAt: days(-29) }),
        row('pending', { createdAt: days(-31) }),
      ],
    });

    await notices.purge(db, new Date());

    expect(await queued(organization)).toEqual(['sent-recent', 'pending']);
  });

  it('com o SMTP fora, tenta até a validade de 48 horas', async () => {
    const { professor, organization, demandId } = await scenario();
    await propose(professor, demandId);
    const row = () =>
      db.emailNotice.findFirstOrThrow({
        where: { userId: organization.userId },
      });
    failing = true;
    const start = (await row()).createdAt.getTime();
    const at = (hours: number) => () => new Date(start + hours * 3_600_000);

    for (let hour = 0; hour <= 44; hour += 2) {
      await dispatcher().sendPending(at(hour + 0.01));
    }
    expect((await row()).failedAt).toBeNull();

    failing = false;
    await dispatcher().sendPending(at(47.9));
    expect(mailsTo(organization)).toHaveLength(1);
  });

  it('não avisa atraso de etapa que foi adiada, e avisa se vencer de novo', async () => {
    const { professor, organization, demandId } = await scenario();
    const id = await propose(professor, demandId);
    await accept(organization, id).expect(200);
    await db.emailNotice.deleteMany({ where: { userId: professor.userId } });
    const due = (day: number) =>
      db.projectMilestone.updateMany({
        where: { projectId: id, step: EtapaProjeto.PLANO },
        data: { dueAt: dueIn(day) },
      });
    await due(-2);
    await notices.overdueSteps(db, new Date());
    await due(20);

    await dispatcher().sendPending();

    expect(mailsTo(professor)).toEqual([]);
    await due(-1);
    await notices.overdueSteps(db, new Date());
    expect(await queued(professor)).toEqual(['step_overdue']);
  });

  it('avisa também o co-docente, cada um com o próprio aviso', async () => {
    const { professor, organization, demandId } = await scenario();
    const coTeacher = await createProfessor();
    const id = await propose(professor, demandId);
    const { courseId } = await db.project.findUniqueOrThrow({ where: { id } });
    await db.courseProfessor.create({
      data: { courseId, professorId: coTeacher.id },
    });

    await accept(organization, id).expect(200);

    expect(await queued(professor)).toEqual(['proposal_accepted']);
    expect(await queued(coTeacher)).toEqual(['proposal_accepted']);
  });
});
