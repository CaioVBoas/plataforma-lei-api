import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  PapelUsuario,
  Prisma,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import * as activeAccount from './../src/common/utils/activeAccount';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { PanelDto } from './../src/modules/panel/dto/panel.dto';
import {
  CLOSED_PROJECT,
  countsTowardLimit,
  COUNTING_PROJECT,
  isClosed,
} from './../src/modules/projects/projects.rules';
import * as locks from './../src/modules/projects/projects.locks';

const SEMESTER = `e2e-${randomUUID()}`;
const LATE_SEMESTER = `e2e-${randomUUID()}`;
const ROUNDS = 10;
const LIMIT_REACHED =
  'O limite de turmas de vocês já foi atingido. Um lugar volta quando um projeto termina ou uma turma desiste.';

interface Account {
  id: number;
  token: string;
  email: string;
}

interface ProjectBody {
  id: number;
  stage: string;
  milestones: unknown[];
  professor: { name: string; email: string | null };
}

interface DemandBody {
  id: string;
  status: string;
  projectId?: string;
  myProposal?: { id: string; stage: string };
}

type Call = () => Promise<request.Response>;

describe('Propostas, limite de turmas e registro (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let jwt: JwtService;
  let blocker: Client;
  const partnerIds: number[] = [];
  const userIds: number[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    // Igual ao main.ts.
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
    jwt = app.get(JwtService);
    blocker = new Client({ connectionString: process.env.DATABASE_URL });
    await blocker.connect();

    const days = (n: number) => new Date(Date.now() + n * 86_400_000);
    const dates = {
      startsAt: days(-30),
      endsAt: days(90),
      midtermAt: days(40),
      finalAt: days(80),
    };
    await db.academicCalendar.createMany({
      data: [
        { semester: SEMESTER, linkDeadline: days(30), ...dates },
        { semester: LATE_SEMESTER, linkDeadline: days(-2), ...dates },
      ],
    });
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    const demand = { partnerId: { in: partnerIds } };
    await db.project.deleteMany({ where: { demand } });
    await db.demand.deleteMany({ where: demand });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.academicCalendar.deleteMany({
      where: { semester: { in: [SEMESTER, LATE_SEMESTER] } },
    });
    await blocker.end();
    await app.close();
  });

  const tokenOf = (userId: number, email: string, role: Role) =>
    jwt.sign({ sub: String(userId), email, role });

  async function createProfessor(): Promise<Account> {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.DOCENTE,
        professor: {
          create: { signupStatus: 'APROVADO', name: 'Aurora', phone: '8191' },
        },
      },
      include: { professor: true },
    });
    userIds.push(user.id);
    return {
      id: user.professor!.id,
      email,
      token: tokenOf(user.id, email, Role.PROFESSOR),
    };
  }

  async function createOrganization(
    classLimit: number | null,
  ): Promise<Account> {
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
            classLimit,
          },
        },
      },
      include: { partner: true },
    });
    userIds.push(user.id);
    partnerIds.push(user.partner!.id);
    return {
      id: user.partner!.id,
      email,
      token: tokenOf(user.id, email, Role.ORGANIZATION),
    };
  }

  async function createDemand(organization: Account): Promise<number> {
    const { id } = await db.demand.create({
      data: {
        partnerId: organization.id,
        title: 'Demanda',
        problem: 'p',
        description: 'd',
        affectedAudience: 'a',
        scopeNote: 'Um protótipo',
        stage: EtapaSubmissao.PUBLICADA,
      },
    });
    return id;
  }

  async function createCourse(professor: Account): Promise<number> {
    const { id } = await db.course.create({
      data: {
        professorId: professor.id,
        name: 'Turma',
        code: randomUUID(),
        semester: SEMESTER,
        enrolledStudents: 30,
      },
    });
    return id;
  }

  // `.then` dispara o pedido na hora; o supertest só envia quando alguém espera.
  const send = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    account: Account,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .auth(account.token, { type: 'bearer' })
      .send(body)
      .then((response) => response);

  const propose = (professor: Account, demandId: number, courseId: number) =>
    send('post', '/projects/proposals', professor, { demandId, courseId });
  const accept = (organization: Account, id: number) =>
    send('post', `/org-portal/proposals/${id}/accept`, organization);
  const refuse = (organization: Account, id: number, body?: object) =>
    send('post', `/org-portal/proposals/${id}/refuse`, organization, body);
  const organizationWithdraws = (
    organization: Account,
    id: number,
    body?: object,
  ) => send('post', `/org-portal/projects/${id}/withdraw`, organization, body);
  const teacherWithdraws = (professor: Account, id: number, body?: object) =>
    send('delete', `/projects/${id}/withdraw`, professor, body);
  const complete = (
    professor: Account,
    id: number,
    step: string,
    body: object = {},
  ) => send('patch', `/projects/${id}/milestones/${step}`, professor, body);
  const register = (professor: Account, id: number) =>
    complete(professor, id, 'sigaa', { sigaaCode: 'PJ-1' });

  async function sentProposal(classLimit: number | null = 1) {
    const professor = await createProfessor();
    const organization = await createOrganization(classLimit);
    const demandId = await createDemand(organization);
    const courseId = await createCourse(professor);
    const response = await propose(professor, demandId, courseId);
    expect(response.status).toBe(201);
    const { id } = response.body as ProjectBody;
    return { professor, organization, demandId, courseId, id };
  }

  async function readyToRegister() {
    const scenario = await sentProposal();
    const { professor, organization, id } = scenario;
    expect((await accept(organization, id)).status).toBe(200);
    expect((await complete(professor, id, 'plan')).status).toBe(200);
    expect((await complete(professor, id, 'kickoff')).status).toBe(200);
    return scenario;
  }

  /** As demandas da organização que o docente vê no cardápio. */
  async function menuOf(professor: Account, organization: Account) {
    const body = (await send('get', '/demands/menu', professor))
      .body as unknown;
    const own = await db.demand.findMany({
      where: { partnerId: organization.id },
      select: { id: true },
    });
    const ids = own.map(({ id }) => String(id));
    return (body as DemandBody[]).filter(({ id }) => ids.includes(id));
  }

  const teacherPanel = (id: number) => `/projects/${id}/panel`;
  const organizationPanel = (id: number) => `/org-portal/projects/${id}/panel`;
  const panelOf = async (professor: Account, id: number) =>
    (await send('get', teacherPanel(id), professor)).body as PanelDto;
  const day = (n: number) =>
    new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  async function negotiating() {
    const scenario = await sentProposal();
    const accepted = await accept(scenario.organization, scenario.id);
    expect(accepted.status).toBe(200);
    return scenario;
  }

  async function closedProject() {
    const scenario = await readyToRegister();
    const { professor, id } = scenario;
    await register(professor, id);
    await complete(professor, id, 'midterm');
    await complete(professor, id, 'final');
    const closed = await complete(professor, id, 'closing', {
      outcome: { summary: 'Em uso', adoption: 'in_use' },
    });
    expect(closed.status).toBe(200);
    return scenario;
  }

  const confirmDelivery = (organization: Account, id: number, body?: object) =>
    send(
      'post',
      `/org-portal/projects/${id}/confirm-delivery`,
      organization,
      body,
    );

  const stageOf = async (id: number) =>
    (await db.project.findUniqueOrThrow({ where: { id } })).stage;

  describe('fluxo', () => {
    it('vai da proposta ao encerramento, com contato só depois do aceite', async () => {
      const { professor, organization, demandId, courseId, id } =
        await sentProposal();
      const organizationContact = async () => {
        const path = `/organizations/${organization.id}`;
        const body = (await send('get', path, professor)).body as unknown;
        return (body as { contact?: object }).contact;
      };

      const sent = await send('get', `/projects/${id}`, professor);
      expect(sent.body).toMatchObject({
        stage: 'sent',
        milestones: [],
        proposalSections: [],
        workloads: [],
        startDate: null,
      });
      expect(await organizationContact()).toBeUndefined();
      expect(await menuOf(professor, organization)).toMatchObject([
        { status: 'open', myProposal: { id: String(id), stage: 'sent' } },
      ]);

      const orgProject = `/org-portal/projects/${id}`;
      expect((await send('get', orgProject, organization)).status).toBe(404);
      const demand = await send(
        'get',
        `/org-portal/demands/${demandId}`,
        organization,
      );
      expect(demand.body).toMatchObject({
        onMenu: true,
        stage: 'open',
        projects: [],
        proposals: [
          { id: String(id), teacherName: 'Aurora', teams: 1, slotsLeft: 1 },
        ],
      });
      expect(JSON.stringify(demand.body)).not.toContain(professor.email);

      const accepted = await accept(organization, id);
      expect(accepted.status).toBe(200);
      const project = accepted.body as ProjectBody;
      expect(project.stage).toBe('negotiating');
      expect(project.milestones).toHaveLength(6);
      expect(project.professor.email).toBe(professor.email);
      expect((await send('get', orgProject, organization)).status).toBe(200);
      expect(await organizationContact()).toMatchObject({ focalName: 'Olga' });
      expect((await propose(professor, demandId, courseId)).status).toBe(422);

      expect((await complete(professor, id, 'plan')).status).toBe(200);
      expect((await complete(professor, id, 'kickoff')).status).toBe(200);
      expect((await register(professor, id)).body).toMatchObject({
        stage: 'registered',
        sigaaCode: 'PJ-1',
      });
      const plan = { sections: [{ order: 1, text: 'novo' }] };
      expect(
        (await send('patch', `/projects/${id}/plan`, professor, plan)).status,
      ).toBe(422);
      expect((await teacherWithdraws(professor, id)).status).toBe(422);
      expect((await organizationWithdraws(organization, id)).status).toBe(422);
      expect(await menuOf(professor, organization)).toEqual([]);

      await complete(professor, id, 'midterm');
      await complete(professor, id, 'final');
      const closed = await complete(professor, id, 'closing', {
        outcome: { summary: 'Em uso', adoption: 'in_use' },
      });
      expect(closed.status).toBe(200);
      const [backOnMenu] = await menuOf(professor, organization);
      expect(backOnMenu).toMatchObject({
        id: String(demandId),
        status: 'open',
        projectId: String(id),
        myProposal: { id: String(id), stage: 'registered' },
      });
    });

    it('turma recusada não propõe de novo; outra turma pode', async () => {
      const { professor, organization, demandId, courseId, id } =
        await sentProposal();

      const refused = await refuse(organization, id, {
        reason: 'Horário não bate.',
      });

      expect(refused.status).toBe(200);
      expect(refused.body).toMatchObject({
        stage: 'refused',
        endedBy: 'organization',
        endReason: 'Horário não bate.',
      });
      expect((await send('get', '/projects', professor)).body).toMatchObject([
        { id, stage: 'refused', endedBy: 'organization' },
      ]);
      expect((await propose(professor, demandId, courseId)).status).toBe(422);
      const other = await createCourse(professor);
      expect((await propose(professor, demandId, other)).status).toBe(201);
    });

    it('desistência guarda autor e motivo, e o corpo é opcional', async () => {
      const first = await sentProposal();
      const withReason = await teacherWithdraws(first.professor, first.id, {
        reason: 'Turma fechou.',
      });
      expect(withReason.status).toBe(204);
      expect(
        (await send('get', `/projects/${first.id}`, first.professor)).body,
      ).toMatchObject({
        stage: 'withdrawn',
        endedBy: 'teacher',
        endReason: 'Turma fechou.',
      });

      const second = await sentProposal();
      const { organization, professor, id } = second;
      expect((await organizationWithdraws(organization, id)).status).toBe(422);
      expect((await teacherWithdraws(professor, id)).status).toBe(204);
    });

    it('recusa texto longo demais e pedido de terceiros', async () => {
      const { professor, organization, demandId, id } = await sentProposal();
      const long = await send('post', '/projects/proposals', professor, {
        demandId,
        courseId: await createCourse(professor),
        message: 'x'.repeat(601),
      });
      expect(long.status).toBe(400);
      const body = { reason: 'x'.repeat(501) };
      expect((await refuse(organization, id, body)).status).toBe(400);
      expect((await teacherWithdraws(professor, id, body)).status).toBe(400);
      expect((await organizationWithdraws(organization, id, body)).status).toBe(
        400,
      );

      const otherOrganization = await createOrganization(1);
      const otherProfessor = await createProfessor();
      expect((await accept(otherOrganization, id)).status).toBe(404);
      expect((await refuse(otherOrganization, id)).status).toBe(404);
      expect((await teacherWithdraws(otherProfessor, id)).status).toBe(404);
      expect(await stageOf(id)).toBe(EstagioProjeto.ENVIADA);
    });

    it('não aceita depois do prazo do semestre', async () => {
      const { organization, courseId, id } = await sentProposal();
      await db.course.update({
        where: { id: courseId },
        data: { semester: LATE_SEMESTER },
      });

      expect((await accept(organization, id)).status).toBe(422);
      expect(await stageOf(id)).toBe(EstagioProjeto.ENVIADA);
    });
  });

  describe('limite', () => {
    it('soma demandas diferentes, tira todas do cardápio e devolve quando abre lugar', async () => {
      const professor = await createProfessor();
      const organization = await createOrganization(2);
      const demands: number[] = [];
      const proposals: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        demands.push(await createDemand(organization));
        const body = (
          await propose(professor, demands[i], await createCourse(professor))
        ).body as unknown;
        proposals.push((body as ProjectBody).id);
      }
      // Proposta sem resposta não ocupa lugar.
      expect(await menuOf(professor, organization)).toHaveLength(3);

      expect((await accept(organization, proposals[0])).status).toBe(200);
      expect(await menuOf(professor, organization)).toHaveLength(3);
      expect((await accept(organization, proposals[1])).status).toBe(200);
      expect(await menuOf(professor, organization)).toEqual([]);

      const refused = await accept(organization, proposals[2]);
      expect(refused.status).toBe(422);
      expect(refused.body).toMatchObject({ message: LIMIT_REACHED });
      expect(await stageOf(proposals[2])).toBe(EstagioProjeto.ENVIADA);

      const watcher = await createProfessor();
      const detail = (await send('get', `/demands/${demands[2]}`, watcher))
        .body as unknown;
      expect(detail).toMatchObject({ demand: { status: 'full' } });
      expect((detail as { demand: DemandBody }).demand).not.toHaveProperty(
        'myProposal',
      );
      expect(
        (await send('post', `/demands/${demands[2]}/watch`, watcher)).body,
      ).toMatchObject({ watching: true });
      expect(
        (await propose(watcher, demands[2], await createCourse(watcher)))
          .status,
      ).toBe(422);

      const list = await send('get', '/org-portal/demands', organization);
      expect(list.body).toContainEqual(
        expect.objectContaining({
          id: String(demands[2]),
          stage: 'open',
          onMenu: false,
          proposals: [
            expect.objectContaining({
              id: String(proposals[2]),
              slotsLeft: 0,
            }),
          ],
        }),
      );

      expect(
        (await organizationWithdraws(organization, proposals[0])).status,
      ).toBe(200);
      expect(await menuOf(professor, organization)).toHaveLength(3);
      expect((await accept(organization, proposals[2])).status).toBe(200);
    });

    it('sem limite definido, vale uma turma por demanda', async () => {
      const { professor, organization, demandId, id } =
        await sentProposal(null);
      const other = await createDemand(organization);
      const rival = (
        await propose(professor, demandId, await createCourse(professor))
      ).body as unknown;

      expect((await accept(organization, id)).status).toBe(200);

      expect(await menuOf(professor, organization)).toMatchObject([
        { id: String(other) },
      ]);
      expect(
        (await accept(organization, (rival as ProjectBody).id)).status,
      ).toBe(422);
    });

    it('a regra em função e o filtro do banco decidem igual', async () => {
      const professor = await createProfessor();
      const demandId = await createDemand(await createOrganization(1));
      const courseId = await createCourse(professor);
      for (const stage of Object.values(EstagioProjeto)) {
        for (const doneAt of [null, new Date()]) {
          const step = EtapaProjeto.ENCERRAMENTO;
          await db.project.create({
            data: {
              demandId,
              courseId,
              title: 't',
              stage,
              milestones: { create: { step, dueAt: new Date(), doneAt } },
            },
          });
        }
      }
      const all = await db.project.findMany({
        where: { demandId },
        include: { milestones: true },
        orderBy: { id: 'asc' },
      });
      const filteredBy = async (where: Prisma.ProjectWhereInput) => {
        const rows = await db.project.findMany({
          where: { AND: [{ demandId }, where] },
          orderBy: { id: 'asc' },
        });
        return rows.map(({ id }) => id);
      };

      expect(all).toHaveLength(10);
      const counting = all.filter(countsTowardLimit).map(({ id }) => id);
      const closed = all.filter(isClosed).map(({ id }) => id);
      expect(counting).toHaveLength(3);
      expect(closed).toHaveLength(1);
      expect(await filteredBy(COUNTING_PROJECT)).toEqual(counting);
      expect(await filteredBy(CLOSED_PROJECT)).toEqual(closed);
    });
  });

  describe('painel', () => {
    it('nasce no aceite e é o mesmo para os dois lados', async () => {
      const { professor, organization, id } = await sentProposal();
      expect((await send('get', teacherPanel(id), professor)).status).toBe(404);
      expect(
        (await send('get', organizationPanel(id), organization)).status,
      ).toBe(404);

      const accepted = (await accept(organization, id)).body as {
        milestones: { step: string; dueAt: string }[];
      };
      const dueDay = (step: string) =>
        accepted.milestones.find((m) => m.step === step)?.dueAt.slice(0, 10);

      const panel = await panelOf(professor, id);
      expect(panel).toEqual({
        version: 1,
        editable: true,
        scope: 'Um protótipo',
        deliverables: '',
        calendar: {
          kickoff: dueDay('kickoff'),
          midterm: dueDay('midterm'),
          final: dueDay('final'),
        },
        requests: [],
        history: [],
      });
      expect(
        (await send('get', organizationPanel(id), organization)).body,
      ).toEqual(panel);
    });

    it('grava só o que mudou, com uma linha de histórico por campo', async () => {
      const { professor, organization, id } = await negotiating();
      const before = await panelOf(professor, id);

      const saved = await send('patch', teacherPanel(id), professor, {
        version: 1,
        scope: 'Um protótipo ',
        deliverables: 'Painel publicado',
        calendar: { midterm: day(45), final: before.calendar.final },
      });

      expect(saved.status).toBe(200);
      const panel = saved.body as PanelDto;
      expect(panel).toMatchObject({
        version: 2,
        scope: 'Um protótipo',
        deliverables: 'Painel publicado',
        calendar: { ...before.calendar, midterm: day(45) },
      });
      const line = { side: 'teacher', at: panel.history[0].at };
      expect(panel.history).toEqual([
        {
          ...line,
          id: expect.any(String) as string,
          field: 'midterm',
          before: before.calendar.midterm,
          after: day(45),
        },
        {
          ...line,
          id: expect.any(String) as string,
          field: 'deliverables',
          before: '',
          after: 'Painel publicado',
        },
      ]);
      const project = await send(
        'get',
        `/org-portal/projects/${id}`,
        organization,
      );
      expect(project.body).toMatchObject({
        agreedDeliverable: 'Painel publicado',
        milestones: expect.arrayContaining([
          expect.objectContaining({
            step: 'midterm',
            dueAt: `${day(45)}T00:00:00.000Z`,
          }),
        ]) as unknown[],
      });

      const same = await send('patch', organizationPanel(id), organization, {
        version: 2,
        deliverables: 'Painel publicado',
      });
      expect(same.status).toBe(200);
      expect(same.body).toEqual(panel);
    });

    it('registra no histórico que a organização mudou', async () => {
      const { professor, organization, id } = await negotiating();

      await send('patch', organizationPanel(id), organization, {
        version: 1,
        deliverables: 'Protótipo navegável',
      });

      const { history } = await panelOf(professor, id);
      expect(history.map(({ side, field }) => ({ side, field }))).toEqual([
        { side: 'organization', field: 'deliverables' },
      ]);
    });

    it('recusa texto que não cabe na coluna, sem erro interno', async () => {
      const { professor, organization, id } = await negotiating();
      // Um a mais que a coluna aceita, contando o seletor de variação.
      const over = (limit: number) => '\u2764\uFE0F'.repeat(limit / 2 + 1);

      const scope = await send('patch', teacherPanel(id), professor, {
        version: 1,
        scope: over(2000),
      });
      const request = await send(
        'post',
        `${organizationPanel(id)}/requests`,
        organization,
        { text: over(1000) },
      );

      expect([scope.status, request.status]).toEqual([400, 400]);
    });

    it('versão velha responde 409 com código e não grava nada', async () => {
      const { professor, organization, id } = await negotiating();
      await send('patch', organizationPanel(id), organization, {
        version: 1,
        scope: 'Escopo da organização',
      });
      const before = await panelOf(professor, id);

      const stale = await send('patch', teacherPanel(id), professor, {
        version: 1,
        deliverables: 'Outro',
        calendar: { final: day(85) },
      });

      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({ code: 'PANEL_OUTDATED' });
      expect(await panelOf(professor, id)).toEqual(before);
    });

    it('recusa datas fora do lugar sem gravar o resto do pedido', async () => {
      const { professor, id } = await negotiating();
      expect((await complete(professor, id, 'plan')).status).toBe(200);
      expect((await complete(professor, id, 'kickoff')).status).toBe(200);
      const before = await panelOf(professor, id);

      const statusOf = async (calendar: object) =>
        (
          await send('patch', teacherPanel(id), professor, {
            version: 1,
            scope: 'Não pode ficar',
            calendar,
          })
        ).status;

      expect(await statusOf({ final: day(91) })).toBe(422);
      expect(await statusOf({ midterm: day(81) })).toBe(422);
      expect(await statusOf({ kickoff: day(16) })).toBe(422);
      expect(await statusOf({ final: '2026-02-31' })).toBe(400);
      expect(await statusOf({ final: '2026-12-01T10:00:00Z' })).toBe(400);
      expect(await statusOf({ sigaa: day(20) })).toBe(400);
      expect(await panelOf(professor, id)).toEqual(before);
      expect(await statusOf({ midterm: day(80) })).toBe(200);
    });

    it('recebe pedidos de ajuste sem mudar a versão', async () => {
      const { professor, organization, id } = await negotiating();
      const requests = `${organizationPanel(id)}/requests`;
      const ask = (text: string) =>
        send('post', requests, organization, { text });

      expect((await ask('  Adiar a entrega  ')).status).toBe(201);
      const second = (await ask('Mudar o escopo')).body as PanelDto;
      expect(second.version).toBe(1);
      expect(second.requests.map(({ text }) => text)).toEqual([
        'Mudar o escopo',
        'Adiar a entrega',
      ]);
      expect((await ask('   ')).status).toBe(400);
      expect((await ask('x'.repeat(1001))).status).toBe(400);

      const resolve = (projectId: number) =>
        send(
          'post',
          `${teacherPanel(projectId)}/requests/${second.requests[1].id}/resolve`,
          professor,
        );
      const resolved = await resolve(id);
      expect(resolved.status).toBe(200);
      const { version, requests: after } = resolved.body as PanelDto;
      expect(version).toBe(1);
      expect(after[0]).not.toHaveProperty('resolvedAt');
      expect(after[1].resolvedAt).toEqual(expect.any(String));
      expect((await resolve(id)).body).toEqual(resolved.body);

      const demandId = await createDemand(organization);
      const other = await db.project.create({
        data: {
          demandId,
          courseId: await createCourse(professor),
          title: 't',
          stage: EstagioProjeto.EM_NEGOCIACAO,
          milestones: {
            create: [
              EtapaProjeto.KICKOFF,
              EtapaProjeto.PARCIAL,
              EtapaProjeto.FINAL,
            ].map((step) => ({ step, dueAt: new Date() })),
          },
        },
      });
      expect((await resolve(other.id)).status).toBe(404);
    });

    it('só o docente, o co-docente e a organização dona alcançam', async () => {
      const { professor, organization, courseId, id } = await negotiating();
      await send('post', `${organizationPanel(id)}/requests`, organization, {
        text: 'Ajuste',
      });
      const [{ id: requestId }] = (await panelOf(professor, id)).requests;
      const coTeacher = await createProfessor();
      await db.courseProfessor.create({
        data: { courseId, professorId: coTeacher.id },
      });
      const stranger = await createProfessor();
      const otherOrganization = await createOrganization(1);
      const edit = { version: 1, scope: 'x' };
      const resolve = `${teacherPanel(id)}/requests/${requestId}/resolve`;
      const requests = `${organizationPanel(id)}/requests`;
      const text = { text: 'Ajuste' };

      const refused = await Promise.all([
        send('get', teacherPanel(id), stranger),
        send('patch', teacherPanel(id), stranger, edit),
        send('post', resolve, stranger),
        send('get', organizationPanel(id), otherOrganization),
        send('patch', organizationPanel(id), otherOrganization, edit),
        send('post', requests, otherOrganization, text),
      ]);
      expect(refused.map(({ status }) => status)).toEqual(
        refused.map(() => 404),
      );
      const wrongPortal = await Promise.all([
        send('get', teacherPanel(id), organization),
        send('get', organizationPanel(id), professor),
        send('post', requests, professor, text),
        send('post', resolve, organization),
      ]);
      expect(wrongPortal.map(({ status }) => status)).toEqual(
        wrongPortal.map(() => 403),
      );
      expect((await send('post', resolve, coTeacher)).status).toBe(200);
      expect(
        (await send('patch', teacherPanel(id), coTeacher, edit)).status,
      ).toBe(200);
    });

    it('vira leitura no registro e some na desistência', async () => {
      const { professor, organization, id } = await readyToRegister();
      const requests = `${organizationPanel(id)}/requests`;
      await send('post', requests, organization, { text: 'Em aberto' });
      await send('patch', teacherPanel(id), professor, {
        version: 1,
        scope: 'Combinado',
      });
      const before = await panelOf(professor, id);
      expect((await register(professor, id)).status).toBe(200);

      const edit = { version: 2, scope: 'Tarde demais' };
      const [{ id: requestId }] = before.requests;
      const refused = [
        await send('patch', teacherPanel(id), professor, edit),
        await send('patch', organizationPanel(id), organization, edit),
        await send('post', requests, organization, { text: 'Mais um' }),
        await send(
          'post',
          `${teacherPanel(id)}/requests/${requestId}/resolve`,
          professor,
        ),
      ];
      expect(refused.map(({ status }) => status)).toEqual([422, 422, 422, 422]);
      expect(await panelOf(professor, id)).toEqual({
        ...before,
        editable: false,
      });

      const second = await negotiating();
      await teacherWithdraws(second.professor, second.id);
      expect(
        (await send('get', teacherPanel(second.id), second.professor)).status,
      ).toBe(404);
      expect(
        (await send('get', organizationPanel(second.id), second.organization))
          .status,
      ).toBe(404);
    });

    it('conta de docente excluída fecha o painel em negociação e mantém o registrado', async () => {
      const open = await negotiating();
      const registered = await readyToRegister();
      for (const { professor, organization, id } of [open, registered]) {
        const path = `${organizationPanel(id)}/requests`;
        await send('post', path, organization, { text: 'Ajuste' });
        await send('patch', teacherPanel(id), professor, {
          version: 1,
          scope: 'Combinado',
        });
      }
      await register(registered.professor, registered.id);

      for (const { professor } of [open, registered]) {
        const { status } = await send('post', '/account/me/delete', professor, {
          typedEmail: professor.email,
        });
        expect(status).toBe(204);
      }

      expect(await stageOf(open.id)).toBe(EstagioProjeto.DESISTIDA);
      expect(
        (await send('get', organizationPanel(open.id), open.organization))
          .status,
      ).toBe(404);
      const kept = await send(
        'get',
        organizationPanel(registered.id),
        registered.organization,
      );
      expect(kept.body).toMatchObject({
        scope: 'Combinado',
        requests: [{ text: 'Ajuste' }],
        history: [{ side: 'teacher', field: 'scope' }],
      });
    });
  });

  describe('entrega', () => {
    const COMMENT = 'A equipe já usa todo dia.';

    it('confirma uma vez, sem mexer em vaga nem no cardápio', async () => {
      const { professor, organization, demandId, id } = await closedProject();
      const menu = await menuOf(professor, organization);
      expect(menu).toMatchObject([{ id: String(demandId), status: 'open' }]);
      const long = { comment: 'x'.repeat(1001) };
      expect((await confirmDelivery(organization, id, long)).status).toBe(400);

      const confirmed = await confirmDelivery(organization, id, {
        comment: ` ${COMMENT} `,
      });

      expect(confirmed.status).toBe(200);
      const delivery = {
        stage: 'registered',
        deliveryConfirmedAt: expect.any(String) as string,
        deliveryComment: COMMENT,
      };
      expect(confirmed.body).toMatchObject(delivery);
      expect(
        (await send('get', `/projects/${id}`, professor)).body,
      ).toMatchObject(delivery);
      const demand = await send(
        'get',
        `/org-portal/demands/${demandId}`,
        organization,
      );
      expect(demand.body).toMatchObject({ projects: [delivery] });
      expect(await menuOf(professor, organization)).toEqual(menu);

      const again = await confirmDelivery(organization, id, { comment: 'b' });
      expect(again.status).toBe(422);
      expect(
        (await send('get', `/projects/${id}`, professor)).body,
      ).toMatchObject({ deliveryComment: COMMENT });
    });

    it('mostra a confirmação a outros docentes, nunca o comentário', async () => {
      const { organization, demandId, id } = await closedProject();
      const outsider = await createProfessor();
      const paths = [
        `/organizations/${organization.id}`,
        '/organizations',
        `/demands/${demandId}`,
        '/demands/menu',
      ];
      const history = async (path: string) => {
        const body = (await send('get', path, outsider)).body as {
          organization: { history: object[] };
        };
        return body.organization.history;
      };
      const outcome = { result: 'Em uso', outcomeAdoption: 'in_use' };
      expect(await history(paths[0])).toMatchObject([
        { ...outcome, deliveryConfirmed: false },
      ]);

      await confirmDelivery(organization, id, { comment: COMMENT });

      for (const path of [paths[0], paths[2]]) {
        expect(await history(path)).toMatchObject([
          { ...outcome, deliveryConfirmed: true },
        ]);
      }
      for (const path of paths) {
        const response = await send('get', path, outsider);
        expect(response.status).toBe(200);
        expect(response.text).not.toContain(COMMENT);
        expect(response.text).not.toContain('deliveryComment');
      }
      expect((await send('get', `/projects/${id}`, outsider)).status).toBe(404);

      // Projeto antigo, encerrado sem dizer se foi adotado.
      await db.project.update({
        where: { id },
        data: { outcomeAdoption: null, outcomeSummary: null },
      });
      for (const path of [paths[0], paths[2]]) {
        expect(await history(path)).toMatchObject([
          { result: '', outcomeAdoption: null },
        ]);
      }
    });

    it('só a dona confirma, e só depois do encerramento', async () => {
      const { professor, organization, id } = await readyToRegister();
      expect((await confirmDelivery(organization, id)).status).toBe(422);
      await register(professor, id);
      expect((await confirmDelivery(organization, id)).status).toBe(422);
      expect((await confirmDelivery(professor, id)).status).toBe(403);

      const refused = await sentProposal();
      expect(
        (await confirmDelivery(refused.organization, refused.id)).status,
      ).toBe(404);
      await refuse(refused.organization, refused.id);
      expect(
        (await confirmDelivery(refused.organization, refused.id)).status,
      ).toBe(404);

      const closed = await closedProject();
      expect((await confirmDelivery(organization, closed.id)).status).toBe(404);
      expect(
        (await confirmDelivery(closed.organization, closed.id)).status,
      ).toBe(200);
    });
  });

  describe('corridas', () => {
    async function waitForBlocked(count: number) {
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const { rows } = await blocker.query<{ blocked: number }>(
          `SELECT count(*)::int AS blocked FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (rows[0].blocked >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(`Não vi ${count} pedidos parados na trava.`);
    }

    /** Para os dois pedidos na trava da organização, na ordem dada, e solta. */
    async function race(partnerId: number, first: Call, second: Call) {
      await blocker.query('BEGIN');
      try {
        await blocker.query(
          'SELECT id FROM partners WHERE id = $1 FOR UPDATE',
          [partnerId],
        );
        const one = first();
        await waitForBlocked(1);
        const two = second();
        await waitForBlocked(2);
        await blocker.query('COMMIT');
        return (await Promise.all([one, two])).map(({ status }) => status);
      } catch (error) {
        await blocker.query('ROLLBACK');
        throw error;
      }
    }

    /**
     * Sem as travas da conta e da organização: os dois pedidos seguem juntos e
     * leem o mesmo estado.
     */
    async function raceWithoutLock(_: number, first: Call, second: Call) {
      let arrived = 0;
      let release = () => {};
      const both = new Promise<void>((resolve) => (release = resolve));
      jest
        .spyOn(activeAccount, 'withActiveAccount')
        .mockImplementation((prisma, _userId, write) =>
          prisma.$transaction(write),
        );
      jest.spyOn(locks, 'lockOrganization').mockImplementation(() => {
        arrived += 1;
        if (arrived === 2) release();
        return both;
      });
      const responses = await Promise.all([first(), second()]);
      jest.restoreAllMocks();
      expect(arrived).toBe(2);
      return responses.map(({ status }) => status);
    }

    interface Scenario {
      partnerId: number;
      calls: [Call, Call];
      /** Confere o estado final. `statuses` vem na ordem de `calls`. */
      isCoherent: (
        statuses: number[],
        secondCallFirst: boolean,
      ) => Promise<boolean>;
    }

    const oneWins = (statuses: number[], success = 200) =>
      [...statuses].sort().join() === [success, 422].join();

    const SCENARIOS: Record<string, () => Promise<Scenario>> = {
      'dois aceites no último lugar, em demandas diferentes': async () => {
        const { professor, organization, id } = await sentProposal(1);
        const rival = (
          await propose(
            professor,
            await createDemand(organization),
            await createCourse(professor),
          )
        ).body as unknown;
        return {
          partnerId: organization.id,
          calls: [
            () => accept(organization, id),
            () => accept(organization, (rival as ProjectBody).id),
          ],
          isCoherent: async (statuses) => {
            const taken = await db.project.count({
              where: {
                demand: { partnerId: organization.id },
                ...COUNTING_PROJECT,
              },
            });
            return taken === 1 && oneWins(statuses);
          },
        };
      },

      'aceite contra desistência do docente': async () => {
        const { professor, organization, id } = await sentProposal();
        return {
          partnerId: organization.id,
          calls: [
            () => accept(organization, id),
            () => teacherWithdraws(professor, id),
          ],
          // Desistir vale antes e depois do aceite: o fim é sempre desistência,
          // e quem chega depois dela não consegue mais aceitar.
          isCoherent: async ([accepted, withdrawn], withdrewFirst) =>
            withdrawn === 204 &&
            accepted === (withdrewFirst ? 422 : 200) &&
            (await stageOf(id)) === EstagioProjeto.DESISTIDA,
        };
      },

      'aceite contra recusa': async () => {
        const { organization, id } = await sentProposal();
        return {
          partnerId: organization.id,
          calls: [
            () => accept(organization, id),
            () => refuse(organization, id),
          ],
          isCoherent: async (statuses) =>
            oneWins(statuses) &&
            (await stageOf(id)) ===
              (statuses[0] === 200
                ? EstagioProjeto.EM_NEGOCIACAO
                : EstagioProjeto.RECUSADA),
        };
      },

      'registro no SIGAA contra desistência da organização': async () => {
        const { professor, organization, id } = await readyToRegister();
        return {
          partnerId: organization.id,
          calls: [
            () => register(professor, id),
            () => organizationWithdraws(organization, id),
          ],
          isCoherent: async (statuses) =>
            oneWins(statuses) &&
            (await stageOf(id)) ===
              (statuses[0] === 200
                ? EstagioProjeto.REGISTRADA
                : EstagioProjeto.DESISTIDA),
        };
      },

      'registro no SIGAA contra edição do painel': async () => {
        const { professor, organization, id } = await readyToRegister();
        return {
          partnerId: organization.id,
          calls: [
            () => register(professor, id),
            () =>
              send('patch', organizationPanel(id), organization, {
                version: 1,
                scope: 'Outro escopo',
              }),
          ],
          // Quem edita antes grava e o registro segue; depois dele, nada muda.
          isCoherent: async ([registered, edited], editedFirst) => {
            const { scope, version, history } = await panelOf(professor, id);
            return (
              registered === 200 &&
              edited === (editedFirst ? 200 : 422) &&
              scope === (editedFirst ? 'Outro escopo' : 'Um protótipo') &&
              version === (editedFirst ? 2 : 1) &&
              history.length === (editedFirst ? 1 : 0)
            );
          },
        };
      },

      'os dois lados editando a mesma versão do painel': async () => {
        const { professor, organization, id } = await negotiating();
        return {
          partnerId: organization.id,
          calls: [
            () =>
              send('patch', teacherPanel(id), professor, {
                version: 1,
                scope: 'Do docente',
              }),
            () =>
              send('patch', organizationPanel(id), organization, {
                version: 1,
                scope: 'Da organização',
              }),
          ],
          isCoherent: async (statuses, organizationFirst) => {
            const { scope, version, history } = await panelOf(professor, id);
            return (
              statuses.join() === (organizationFirst ? '409,200' : '200,409') &&
              scope === (organizationFirst ? 'Da organização' : 'Do docente') &&
              version === 2 &&
              history.length === 1
            );
          },
        };
      },

      'desistência contra edição do painel': async () => {
        const { professor, organization, id } = await negotiating();
        return {
          partnerId: organization.id,
          calls: [
            () => teacherWithdraws(professor, id),
            () =>
              send('patch', organizationPanel(id), organization, {
                version: 1,
                scope: 'Outro escopo',
              }),
          ],
          isCoherent: async ([withdrawn, edited], editedFirst) =>
            withdrawn === 204 &&
            edited === (editedFirst ? 200 : 404) &&
            (await db.panelChange.count({ where: { projectId: id } })) ===
              (editedFirst ? 1 : 0),
        };
      },

      'duas confirmações da mesma entrega': async () => {
        const { organization, id } = await closedProject();
        const confirm = (comment: string) => () =>
          confirmDelivery(organization, id, { comment });
        return {
          partnerId: organization.id,
          calls: [confirm('primeira'), confirm('segunda')],
          isCoherent: async (statuses, secondCallFirst) => {
            const { deliveryComment } = await db.project.findUniqueOrThrow({
              where: { id },
            });
            return (
              oneWins(statuses) &&
              deliveryComment === (secondCallFirst ? 'segunda' : 'primeira')
            );
          },
        };
      },

      'clique duplo na proposta': async () => {
        const { professor, organization, demandId } = await sentProposal();
        const courseId = await createCourse(professor);
        const call = () => propose(professor, demandId, courseId);
        return {
          partnerId: organization.id,
          calls: [call, call],
          isCoherent: async (statuses) =>
            oneWins(statuses, 201) &&
            (await db.project.count({ where: { demandId, courseId } })) === 1,
        };
      },
    };

    async function play(
      runner: typeof race,
      prepare: () => Promise<Scenario>,
      secondCallFirst: boolean,
    ): Promise<boolean> {
      const { partnerId, calls, isCoherent } = await prepare();
      const [a, b] = calls;
      const statuses = secondCallFirst
        ? (await runner(partnerId, b, a)).reverse()
        : await runner(partnerId, a, b);
      return isCoherent(statuses, secondCallFirst);
    }

    it.each(Object.entries(SCENARIOS))(
      `%s: ${ROUNDS} rodadas, cada lado chegando primeiro em metade`,
      async (_, prepare) => {
        for (let round = 0; round < ROUNDS; round += 1) {
          expect(await play(race, prepare, round % 2 === 1)).toBe(true);
        }
      },
      60_000,
    );

    it.each(Object.entries(SCENARIOS))(
      'controle, sem as travas: %s dá errado',
      async (_, prepare) => {
        const results: boolean[] = [];
        for (let round = 0; round < ROUNDS; round += 1) {
          results.push(await play(raceWithoutLock, prepare, false));
        }
        expect(results).toContain(false);
      },
      60_000,
    );
  });
});
