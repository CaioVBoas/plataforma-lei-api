import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EtapaProjeto,
  EtapaSubmissao,
  PapelUsuario,
  SituacaoCadastro,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { recifeDay } from './../src/common/utils/recifeDay';
import { PrismaService } from './../src/database/prisma.service';
import { DisciplineDto } from './../src/modules/disciplines/dto/discipline.dto';
import { PanelDto } from './../src/modules/panel/dto/panel.dto';

const PREFIX = `e2e-turma-${randomUUID().slice(0, 8)}`;
const SEMESTER = `${PREFIX}-semestre`;

const CODED = `${PREFIX}-com-codigo`;
const NO_CODE_A = `${PREFIX}-sem-codigo-a`;
const NO_CODE_B = `${PREFIX}-sem-codigo-b`;
const PENDING = `${PREFIX}-em-analise`;
const THEIRS = `${PREFIX}-de-outro`;

/** Dia contado de hoje, em `AAAA-MM-DD`. */
const day = (offset: number) =>
  new Date(Date.parse(recifeDay(new Date())) + offset * 86_400_000)
    .toISOString()
    .slice(0, 10);

const DATES = {
  linkDeadline: day(30),
  midtermAt: day(60),
  finalAt: day(90),
  endsAt: day(100),
};

interface Account {
  id: number;
  userId: number;
  token: string;
}

describe('Turma pela cadeira do catálogo (e2e)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let teacher: Account;
  let organization: Account;
  let previousCurrent: number[] = [];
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
    await app.init();
    db = app.get(PrismaService);

    previousCurrent = (
      await db.academicCalendar.findMany({
        where: { isCurrent: true },
        select: { id: true },
      })
    ).map(({ id }) => id);
    await db.academicCalendar.updateMany({ data: { isCurrent: false } });
    // Como 2027.1: só o início, e cada turma define os prazos
    await db.academicCalendar.create({
      data: {
        semester: SEMESTER,
        isCurrent: true,
        startsAt: new Date(day(-10)),
      },
    });
    await db.catalogCourse.createMany({
      data: [
        catalogRow(CODED, `${PREFIX}-C1`, [8, 5]),
        catalogRow(NO_CODE_A, null, [2]),
        catalogRow(NO_CODE_B, null, [null]),
        catalogRow(PENDING, null, [1]),
        catalogRow(THEIRS, null, [1]),
      ],
    });
  });

  beforeEach(async () => {
    teacher = await createTeacher({
      [CODED]: SituacaoCadastro.APROVADO,
      [NO_CODE_A]: SituacaoCadastro.APROVADO,
      [NO_CODE_B]: SituacaoCadastro.APROVADO,
      [PENDING]: SituacaoCadastro.EM_ANALISE,
    });
    organization = await createOrganization();
  });

  afterAll(async () => {
    const partner = { userId: { in: userIds } };
    await db.project.deleteMany({ where: { demand: { partner } } });
    await db.demand.deleteMany({ where: { partner } });
    await db.course.deleteMany({
      where: { professor: { userId: { in: userIds } } },
    });
    await db.partner.deleteMany({ where: partner });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.catalogCourse.deleteMany({
      where: { key: { startsWith: PREFIX } },
    });
    await db.academicCalendar.delete({ where: { semester: SEMESTER } });
    await db.academicCalendar.updateMany({
      where: { id: { in: previousCurrent } },
      data: { isCurrent: true },
    });
    await app.close();
  });

  function catalogRow(
    key: string,
    code: string | null,
    periods: (number | null)[],
  ) {
    return {
      key,
      code,
      name: `Cadeira ${key}`,
      workloadHours: 60,
      programs: periods.map((period) => ({ program: 'CC', period })),
      sourceProgram: 'CC',
      sourcePage: 1,
    };
  }

  async function createUser(role: PapelUsuario, appRole: Role) {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: { email, passwordHash: 'x', role },
    });
    userIds.push(user.id);
    const token = app
      .get(JwtService)
      .sign({ sub: String(user.id), email, role: appRole });
    return { userId: user.id, token };
  }

  async function createTeacher(
    cadeiras: Record<string, SituacaoCadastro> = {},
  ): Promise<Account> {
    const user = await createUser(PapelUsuario.DOCENTE, Role.PROFESSOR);
    const rows = await db.catalogCourse.findMany({
      where: { key: { in: Object.keys(cadeiras) } },
    });
    const { id } = await db.professor.create({
      data: {
        userId: user.userId,
        name: 'Docente',
        signupStatus: 'APROVADO',
        catalogCourses: {
          create: rows.map((row) => ({
            catalogCourseId: row.id,
            status: cadeiras[row.key],
          })),
        },
      },
    });
    return { id, ...user };
  }

  async function createOrganization(): Promise<Account> {
    const user = await createUser(PapelUsuario.PARCEIRO, Role.ORGANIZATION);
    const { id } = await db.partner.create({
      data: {
        userId: user.userId,
        name: 'ONG',
        type: TipoParceiro.EMPRESA,
        classLimit: 5,
      },
    });
    return { id, ...user };
  }

  async function createDemand(): Promise<number> {
    const { id } = await db.demand.create({
      data: {
        partnerId: organization.id,
        title: 'Demanda',
        problem: 'p',
        description: 'd',
        affectedAudience: 'a',
        stage: EtapaSubmissao.PUBLICADA,
      },
    });
    return id;
  }

  /** Turma anterior ao catálogo: sem cadeira e sem datas. */
  const createOldCourse = (semester = SEMESTER) =>
    db.course.create({
      data: {
        professorId: teacher.id,
        name: 'Turma antiga',
        code: randomUUID().slice(0, 8),
        semester,
        enrolledStudents: 30,
      },
    });

  const call = (
    method: 'get' | 'post' | 'patch',
    path: string,
    as: Account,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${as.token}`)
      .send(body);

  const create = (courseKey: string, change: object = {}, as = teacher) =>
    call('post', '/disciplines', as, {
      courseKey,
      students: 30,
      dates: DATES,
      ...change,
    });

  async function created(courseKey: string, change: object = {}) {
    const response = await create(courseKey, change);
    expect(response.status).toBe(201);
    return response.body as DisciplineDto;
  }

  const messageOf = (body: unknown) => (body as { message: string }).message;

  it('monta a turma com o que vem do catálogo', async () => {
    await expect(created(CODED)).resolves.toMatchObject({
      name: `Cadeira ${CODED}`,
      code: `${PREFIX}-C1`,
      courseKey: CODED,
      semester: SEMESTER,
      level: 'intermediate',
      students: 30,
      teamSize: 5,
      skills: [],
      dates: DATES,
    });
    await expect(created(NO_CODE_A, { students: 2 })).resolves.toMatchObject({
      code: '',
      level: 'intro',
      teamSize: 2,
    });
  });

  it('responde igual para cadeira em análise, de outro docente ou inexistente', async () => {
    await createTeacher({ [THEIRS]: SituacaoCadastro.APROVADO });

    const responses = [];
    for (const key of [PENDING, THEIRS, `${PREFIX}-nenhuma`]) {
      const response = await create(key);
      responses.push({
        status: response.status,
        body: response.body as unknown,
      });
    }

    expect(responses[0]).toMatchObject({
      status: 422,
      body: { message: 'Escolha uma das suas cadeiras aprovadas.' },
    });
    expect(responses[1]).toEqual(responses[0]);
    expect(responses[2]).toEqual(responses[0]);
    expect(await db.course.count({ where: { professorId: teacher.id } })).toBe(
      0,
    );
  });

  it('aceita duas cadeiras sem código no semestre e recusa a repetida', async () => {
    await created(NO_CODE_A);
    await created(NO_CODE_B);

    const repeated = await create(NO_CODE_A);

    expect(repeated.status).toBe(409);
    expect(messageOf(repeated.body)).toBe(
      'Você já tem uma turma desta cadeira neste semestre.',
    );
  });

  it('cadastros simultâneos da mesma cadeira criam uma turma só', async () => {
    const statuses = await Promise.all(
      [1, 2, 3].map(async () => (await create(NO_CODE_A)).status),
    );

    expect(statuses.sort()).toEqual([201, 409, 409]);
    expect(await db.course.count({ where: { professorId: teacher.id } })).toBe(
      1,
    );
  });

  it.each([
    [{ linkDeadline: day(-11) }, /antes do início do semestre/],
    [{ linkDeadline: day(-1) }, /antes de hoje/],
    [{ midtermAt: day(29) }, /entrega parcial/],
    [{ finalAt: day(59) }, /entrega final não pode/],
    [{ endsAt: day(89) }, /fim do semestre não pode vir antes/],
    [{ endsAt: day(400) }, /um ano depois/],
  ])('recusa as datas %j', async (change, message) => {
    const response = await create(CODED, { dates: { ...DATES, ...change } });

    expect(response.status).toBe(422);
    expect(messageOf(response.body)).toMatch(message);
  });

  it('propõe e aceita com o prazo no próprio dia, e as etapas não mudam depois', async () => {
    const dates = { ...DATES, linkDeadline: day(0) };
    const course = await created(CODED, { dates });
    const proposal = await call('post', '/projects/proposals', teacher, {
      demandId: await createDemand(),
      courseId: Number(course.id),
    });
    expect(proposal.status).toBe(201);
    const { id, course: shown } = proposal.body as {
      id: number;
      course: Record<string, unknown>;
    };
    expect(shown).not.toHaveProperty('linkDeadline');

    const accepted = await call(
      'post',
      `/org-portal/proposals/${id}/accept`,
      organization,
    );
    expect(accepted.status).toBe(200);

    const dueDates = async () =>
      Object.fromEntries(
        (await db.projectMilestone.findMany({ where: { projectId: id } })).map(
          ({ step, dueAt }) => [step, dueAt.toISOString().slice(0, 10)],
        ),
      );
    const before = await dueDates();
    expect(before).toMatchObject({
      [EtapaProjeto.SIGAA]: dates.linkDeadline,
      [EtapaProjeto.PARCIAL]: dates.midtermAt,
      [EtapaProjeto.FINAL]: dates.finalAt,
      [EtapaProjeto.ENCERRAMENTO]: dates.endsAt,
    });

    const changed = await call('patch', `/disciplines/${course.id}`, teacher, {
      dates: {
        linkDeadline: day(5),
        midtermAt: day(10),
        finalAt: day(20),
        endsAt: day(21),
      },
    });
    expect(changed.status).toBe(200);
    expect(await dueDates()).toEqual(before);

    // O painel vai só até o fim da turma, agora encurtada
    const panel = `/org-portal/projects/${id}/panel`;
    const { version } = (await call('get', panel, organization))
      .body as PanelDto;
    const late = await call('patch', panel, organization, {
      version,
      calendar: { final: day(22) },
    });
    expect(late.status).toBe(422);
    expect(messageOf(late.body)).toBe(
      'As datas precisam ficar dentro do semestre.',
    );
    const inside = await call('patch', panel, organization, {
      version,
      calendar: { midterm: day(15), final: day(21) },
    });
    expect(inside.status).toBe(200);
  });

  it('turma antiga sem datas: sai no formato novo e propor pede as datas', async () => {
    const { id } = await createOldCourse();

    const shown = await call('get', `/disciplines/${id}`, teacher);
    expect(shown.body).toMatchObject({ courseKey: null, dates: null });

    const proposal = await call('post', '/projects/proposals', teacher, {
      demandId: await createDemand(),
      courseId: id,
    });
    expect(proposal.status).toBe(422);
    expect(messageOf(proposal.body)).toMatch(/ainda não foram preenchidas/);

    const patched = await call('patch', `/disciplines/${id}`, teacher, {
      name: 'Outro nome',
      dates: DATES,
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toMatchObject({ name: 'Outro nome', dates: DATES });
  });

  it('turma antiga segue com as datas do calendário', async () => {
    const semester = `${PREFIX}-antigo`;
    await db.academicCalendar.create({
      data: {
        semester,
        startsAt: new Date(day(-100)),
        linkDeadline: new Date(day(3)),
        midtermAt: new Date(day(4)),
        finalAt: new Date(day(5)),
        endsAt: new Date(day(6)),
      },
    });
    const { id } = await createOldCourse(semester);

    const shown = await call('get', `/disciplines/${id}`, teacher);
    expect(shown.body).toMatchObject({
      dates: { linkDeadline: day(3), endsAt: day(6) },
    });
    const proposal = await call('post', '/projects/proposals', teacher, {
      demandId: await createDemand(),
      courseId: id,
    });
    expect(proposal.status).toBe(201);

    await db.project.deleteMany({ where: { courseId: id } });
    await db.course.delete({ where: { id } });
    await db.academicCalendar.delete({ where: { semester } });
  });

  it('não troca nome nem código de turma com cadeira', async () => {
    const course = await created(CODED);

    const response = await call('patch', `/disciplines/${course.id}`, teacher, {
      name: 'Outro',
    });

    expect(response.status).toBe(422);
  });

  it('o calendário sem prazos devolve nulos', async () => {
    const response = await call('get', '/calendar/current', teacher);

    expect(response.body).toMatchObject({
      id: SEMESTER,
      startsAt: day(-10),
      linkDeadline: null,
      midtermAt: null,
      finalAt: null,
      endsAt: null,
    });
  });
});
