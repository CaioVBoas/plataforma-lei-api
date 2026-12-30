import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EtapaProjeto,
  EtapaSubmissao,
  ForcaMatch,
  PapelUsuario,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import {
  AiGenerateRequest,
  AiGeneration,
  AiProviderError,
} from './../src/modules/ai/aiProvider';
import { AiQuota } from './../src/modules/ai/aiQuota';
import { AiService } from './../src/modules/ai/ai.service';
import { AI_RUNTIME } from './../src/modules/ai/aiRuntime';
import {
  CatalogEntry,
  importCourseCatalog,
} from './../src/modules/courseCatalog/courseCatalog.import';
import { MATCH_PROMPT } from './../src/modules/matchmaking/match.prompt';
import { MatchService } from './../src/modules/matchmaking/match.service';
import { Notices } from './../src/modules/notices/notices.service';
import { MatchStrength } from './../src/modules/matchmaking/match.types';
import { visibleAutomaticInvitations } from './../src/modules/matchmaking/automaticInvitations';
import { InvitationThreshold } from './../src/modules/matchmaking/invitationThreshold';
import {
  MatchQueue,
  requestMatchJobs,
} from './../src/modules/matchmaking/matchQueue.service';
import { TECHNICAL_TEXT_PROMPT } from './../src/modules/technicalText/technicalText.prompt';
import { TechnicalTextQueue } from './../src/modules/technicalText/technicalTextQueue.service';
import { TechnicalTextService } from './../src/modules/technicalText/technicalText.service';
import {
  MATCH_WAIT_MS,
  NoticeDispatcher,
} from './../src/modules/notices/noticeDispatcher.service';
import {
  EmailSender,
  SendMailOptions,
} from './../src/modules/notifications/emailSender';
import { TriageQueue } from './../src/modules/triage/triageQueue.service';
import { raceAgainst } from './support/raceAgainst';

// Só com o e-mail ligado a fila de avisos existe. O remetente é falso e o
// servidor não resolve: nada sai da máquina.
process.env.MAIL_ENABLED = 'true';
process.env.SMTP_HOST = 'smtp.invalid';
process.env.MAIL_FROM = 'teste@plei.invalid';
process.env.FRONTEND_URL = 'http://plei.invalid';

/** Só as demandas com a marca no título combinam; as do seed saem fracas. */
const MARK = 'Ensaio do match';
const MINUTE = 60_000;
const SKILL = 'Desenvolvimento web';
const COURSE_KEY = 'desenvolvimento-de-software';

type Step = 'search' | 'decision' | 'match' | 'translation';

interface MatchInput {
  demand: { title: string; description: string };
  courses: { number: number; name: string; skills: string[] }[];
}

/** Responde conforme a etapa. O teste troca `before` para falhar ou parar. */
class ScriptedProvider {
  readonly name = 'fake';
  readonly model = 'fake';
  readonly sent: { step: Step; raw: string }[] = [];
  people: { kind: 'NOME'; excerpt: string }[] = [];
  /** Responde texto que não é JSON, para forçar saída inválida. */
  garbled = false;
  /** Pelo nome da turma; sem entrada, `strong`. */
  strengths: Record<string, MatchStrength> = {};
  before: (step: Step, raw: string) => Promise<void> | void = () => {};

  async generate({ system, input }: AiGenerateRequest): Promise<AiGeneration> {
    const step = stepOf(system);
    this.sent.push({ step, raw: input });
    await this.before(step, input);
    if (this.garbled) {
      return {
        text: 'isto não é JSON',
        model: this.model,
        inputTokens: 1,
        outputTokens: 1,
        stopReason: 'completed',
      };
    }
    return {
      text: JSON.stringify(this.answer(step, input)),
      model: this.model,
      inputTokens: 1,
      outputTokens: 1,
      stopReason: 'completed',
    };
  }

  /** As chamadas de match sobre demandas deste arquivo. */
  matchCalls(): MatchInput[] {
    return this.sent
      .filter(({ step }) => step === 'match')
      .map(({ raw }) => JSON.parse(raw) as MatchInput)
      .filter(({ demand }) => demand.title.includes(MARK));
  }

  private answer(step: Step, input: string): object {
    if (step === 'translation') {
      const { answer } = JSON.parse(input) as { answer: string };
      return {
        people: this.people,
        terms: [{ plain: 'no celular', technical: 'rede móvel' }],
        technicalText:
          (answer.includes('MySQL')
            ? 'A base usa rede móvel e Oracle.'
            : 'A conexão é por rede móvel.') +
          (answer.includes('[organização]')
            ? ' Fale com [contato] e [organização].'
            : ''),
      };
    }
    if (step === 'search') {
      return {
        people: this.people,
        need: 'Cadastro',
        candidates: [COURSE_KEY],
      };
    }
    if (step === 'decision') {
      return {
        request: 'Controlar empréstimos',
        deciding: null,
        gap: null,
        scopeFit: 'CABE_NO_SEMESTRE',
        blockKind: null,
        decision: 'PUBLICAR',
        reason: 'O problema está claro.',
        question: null,
        title: `${MARK}: empréstimos`,
        headline: 'O caderno se perde.',
        courses: [
          {
            key: COURSE_KEY,
            passage: 1,
            reason: 'A turma constrói o sistema.',
            skills: ['Testes de software'],
          },
        ],
        scopeCut: null,
        risks: [],
        constraints: [],
        sensitive: false,
      };
    }
    const { demand, courses } = JSON.parse(input) as MatchInput;
    return {
      matches: courses.map(({ number, name, skills }) => ({
        number,
        quote: skills[0],
        strength: demand.title.includes(MARK)
          ? (this.strengths[name] ?? 'strong')
          : 'weak',
        reason: `A turma trabalha ${skills[0]}.`,
      })),
    };
  }
}

function stepOf(system: string): Step {
  if (system === MATCH_PROMPT) return 'match';
  if (system === TECHNICAL_TEXT_PROMPT) return 'translation';
  return system.includes('<catalogo>') ? 'search' : 'decision';
}

interface Teacher {
  id: number;
  token: string;
}

interface Organization {
  partnerId: number;
  token: string;
}

interface MenuDemand {
  id: string;
  match?: { disciplineId: string; strength: string; reason: string };
  invitation?: { automatic?: boolean; from: string; message: string };
}

describe('Match e indicação (Postgres real, provedor falso)', () => {
  let app: INestApplication<App>;
  let ai: ScriptedProvider;
  let db: PrismaService;
  let queue: MatchQueue;
  /** Outro processo: fila própria, sobre o mesmo banco. */
  let otherQueue: MatchQueue;
  let triageQueue: TriageQueue;
  let teacher: Teacher;
  let organization: Organization;
  const userIds: number[] = [];
  const partnerIds: number[] = [];
  const professorIds: number[] = [];
  const mails: SendMailOptions[] = [];
  let deadline: { semester: string; linkDeadline: Date | null } | undefined;
  const catalogKeys: string[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmailSender)
      .useValue({
        send: (mail: SendMailOptions) => {
          mails.push(mail);
          return Promise.resolve();
        },
      })
      .overrideProvider(AI_RUNTIME)
      .useFactory({
        factory: () => ({
          prices: null,
          provider: {
            name: 'fake',
            model: 'fake',
            generate: (sent: AiGenerateRequest) => ai.generate(sent),
          },
        }),
      })
      .compile();
    app = module.createNestApplication<INestApplication<App>>();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    // Cada teste decide quando as filas andam
    jest.spyOn(app.get(MatchQueue), 'wake').mockReturnValue();
    jest.spyOn(app.get(TriageQueue), 'wake').mockReturnValue();
    jest.spyOn(app.get(TechnicalTextQueue), 'wake').mockReturnValue();
    await app.listen(0, '127.0.0.1');
    // O envio de avisos também anda só quando o teste manda
    app.get(NoticeDispatcher).onModuleDestroy();
    db = app.get(PrismaService);
    triageQueue = app.get(TriageQueue);
    const catalog = JSON.parse(
      readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
    ) as CatalogEntry[];
    await importCourseCatalog(db, catalog);
    await ensureCurrentSemester();
    // Propostas precisam do prazo do semestre aberto
    deadline = await db.academicCalendar.findFirstOrThrow({
      where: { isCurrent: true },
      select: { semester: true, linkDeadline: true },
    });
    await db.academicCalendar.update({
      where: { semester: deadline.semester },
      data: { linkDeadline: new Date('2099-12-01') },
    });
  }, 60_000);

  beforeEach(async () => {
    for (const level of ['warn', 'error', 'log'] as const) {
      jest.spyOn(Logger.prototype, level).mockReturnValue();
    }
    ai = new ScriptedProvider();
    queue = newQueue();
    otherQueue = newQueue();
    teacher = await createTeacher();
    organization = await createOrganization();
  });

  afterEach(async () => {
    await db.matchJob.deleteMany();
    await db.triageJob.deleteMany();
    await db.project.deleteMany({
      where: { demand: { partnerId: { in: partnerIds } } },
    });
    await db.demand.deleteMany({ where: { partnerId: { in: partnerIds } } });
    await db.course.deleteMany({
      where: { professorId: { in: professorIds } },
    });
  });

  afterAll(async () => {
    await db.academicCalendar.updateMany({
      where: { semester: deadline?.semester },
      data: { linkDeadline: deadline?.linkDeadline },
    });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.catalogCourse.deleteMany({ where: { key: { in: catalogKeys } } });
    await app.close();
  });

  const newQueue = (service = app.get(AiService)) =>
    new MatchQueue(
      db,
      app.get(MatchService),
      service,
      app.get(Notices),
      app.get(InvitationThreshold),
      new AiQuota(),
    );

  async function ensureCurrentSemester() {
    const current = await db.academicCalendar.findFirst({
      where: { isCurrent: true },
    });
    if (current) return;
    const day = new Date('2099-03-01');
    await db.academicCalendar.create({
      data: {
        semester: '2099.1',
        startsAt: day,
        endsAt: new Date('2099-07-30'),
        linkDeadline: day,
        midtermAt: day,
        finalAt: day,
        isCurrent: true,
      },
    });
  }

  async function createUser(role: PapelUsuario) {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: { email, passwordHash: 'x', role },
    });
    userIds.push(user.id);
    const appRole =
      role === PapelUsuario.DOCENTE ? Role.PROFESSOR : Role.ORGANIZATION;
    const token = app
      .get(JwtService)
      .sign({ sub: String(user.id), email, role: appRole });
    return { userId: user.id, token };
  }

  async function createTeacher(): Promise<Teacher> {
    const { userId, token } = await createUser(PapelUsuario.DOCENTE);
    const professor = await db.professor.create({
      data: { userId, name: 'Docente do ensaio', signupStatus: 'APROVADO' },
    });
    professorIds.push(professor.id);
    return { id: professor.id, token };
  }

  async function createOrganization(): Promise<Organization> {
    const { userId, token } = await createUser(PapelUsuario.PARCEIRO);
    const partner = await db.partner.create({
      data: {
        userId,
        name: 'ONG Segredo Vivo',
        focalName: 'Contato Reservado',
        type: TipoParceiro.EMPRESA,
      },
    });
    partnerIds.push(partner.id);
    return { partnerId: partner.id, token };
  }

  const call = async (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    as: { token: string },
    body?: object,
  ) => {
    const response = await request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${as.token}`)
      .send(body);
    return { status: response.status, body: response.body as unknown };
  };

  /** Cadeira só do ensaio, aprovada para o docente. */
  async function approveCadeira(token: string): Promise<string> {
    const key = `e2e-match-${randomUUID()}`;
    catalogKeys.push(key);
    const { sub } = app.get(JwtService).decode<{ sub: string }>(token);
    const professor = await db.professor.findUniqueOrThrow({
      where: { userId: Number(sub) },
    });
    await db.catalogCourse.create({
      data: {
        key,
        name: key,
        workloadHours: 60,
        programs: [],
        sourceProgram: 'CC',
        sourcePage: 1,
        professors: {
          create: { professorId: professor.id, status: 'APROVADO' },
        },
      },
    });
    return key;
  }

  /**
   * Turma com nome e competências à escolha, como as anteriores ao catálogo:
   * criada pela API e solta da cadeira.
   */
  async function createCourse(
    name = 'Turma do ensaio',
    change: object = {},
    as = teacher,
  ): Promise<number> {
    const { startsAt } = await db.academicCalendar.findFirstOrThrow({
      where: { isCurrent: true },
    });
    const base = Math.max(startsAt.getTime(), Date.now());
    const day = new Date(base + 30 * 86_400_000).toISOString().slice(0, 10);
    const { status, body } = await call('post', '/disciplines', as, {
      courseKey: await approveCadeira(as.token),
      students: 20,
      dates: {
        linkDeadline: day,
        midtermAt: day,
        finalAt: day,
        endsAt: day,
      },
    });
    expect(status).toBe(201);
    const id = Number((body as { id: string }).id);
    await db.course.update({
      where: { id },
      data: { catalogCourseId: null },
    });
    const patched = await call('patch', `/disciplines/${id}`, as, {
      name,
      code: randomUUID().slice(0, 8),
      level: 'advanced',
      skills: [SKILL],
      ...change,
    });
    expect(patched.status).toBe(200);
    return id;
  }

  const patchCourse = async (id: number, change: object) => {
    const { status } = await call(
      'patch',
      `/disciplines/${id}`,
      teacher,
      change,
    );
    expect(status).toBe(200);
  };

  /** Dados de uma demanda publicada; a mais nova é a de maior `age`. */
  const demandData = (age: number) => ({
    partnerId: organization.partnerId,
    title: `${MARK} ${age}`,
    problem: 'O caderno se perde.',
    description: 'Os livros somem.',
    affectedAudience: 'Leitores',
    stage: EtapaSubmissao.PUBLICADA,
    publishedAt: new Date(Date.UTC(2026, 0, 1 + age)),
    skills: {
      create: {
        skill: {
          connectOrCreate: {
            where: { name: SKILL },
            create: { name: SKILL },
          },
        },
      },
    },
  });

  async function publishDirect(age: number): Promise<number> {
    const demand = await db.demand.create({ data: demandData(age) });
    return demand.id;
  }

  const menu = async (as = teacher): Promise<MenuDemand[]> => {
    const { status, body } = await call('get', '/demands/menu', as);
    expect(status).toBe(200);
    const mine = new Set(
      (
        await db.demand.findMany({
          where: { partnerId: organization.partnerId },
          select: { id: true },
        })
      ).map(({ id }) => String(id)),
    );
    return (body as MenuDemand[]).filter(({ id }) => mine.has(id));
  };

  const invited = async () =>
    (await menu())
      .filter(({ invitation }) => invitation?.automatic)
      .map(({ id }) => Number(id))
      .sort((a, b) => a - b);

  const matchesOf = (demandId: number) =>
    db.demandMatch.findMany({
      where: { demandId },
      orderBy: { courseId: 'asc' },
    });

  /** Só os das demandas deste teste: o banco pode ter as do seed. */
  const jobsOfTeacher = () =>
    db.matchJob.findMany({
      where: {
        professorId: teacher.id,
        demand: { partnerId: organization.partnerId },
      },
      orderBy: { id: 'asc' },
    });

  const at = (ms: number) => () => new Date(Date.now() + ms);

  /** Para na chamada sobre uma demanda deste arquivo até o teste liberar. */
  function pauseAtMatch() {
    let release = () => {};
    let arrived = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    ai.before = async (step, raw) => {
      if (step !== 'match' || !raw.includes(MARK)) return;
      ai.before = () => {};
      arrived();
      await released;
    };
    return { reached, release: () => release() };
  }

  it('publicar pela triagem gera o match, sem nomes na chamada', async () => {
    const courseId = await createCourse();
    ai.people = [{ kind: 'NOME', excerpt: 'Zefa' }];
    await db.partner.update({
      where: { id: organization.partnerId },
      data: { classLimit: 3 },
    });
    const { body } = await call(
      'post',
      '/org-portal/demands/submit',
      organization,
      {
        draft: {
          description:
            'Dona Zefa, da ONG Segredo Vivo, anota os livros. Quem responde é Contato Reservado.',
          affectedPublic: 'Leitores',
          expectedOutcome: 'Saber quem está com cada livro',
          offers: ['Um computador'],
        },
        consent: true,
      },
    );
    const demandId = Number((body as { id: string }).id);

    await triageQueue.runPending();
    const published = await menu();
    expect(published).toHaveLength(1);
    expect(published[0]).not.toHaveProperty('match');
    await queue.runPending();

    expect((await menu())[0].match).toEqual({
      disciplineId: String(courseId),
      strength: 'strong',
      reason: `A turma trabalha ${SKILL}.`,
    });
    const detail = await call('get', `/demands/${demandId}`, teacher);
    expect(detail.body).toMatchObject({
      demand: { match: { disciplineId: String(courseId) } },
    });
    const [sent] = ai.matchCalls();
    expect(sent.demand.description).toContain('[organização]');
    expect(JSON.stringify(sent)).not.toMatch(/Zefa|Segredo|Reservado/);
    const stored = await db.demand.findUniqueOrThrow({
      where: { id: demandId },
    });
    expect(stored.description).toContain('Dona Zefa');
    expect(stored.anonymousDescription).not.toContain('Zefa');
  });

  it('turma editada apaga o match e calcula de novo', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    await queue.runPending();
    expect(await matchesOf(demandId)).toMatchObject([
      { courseId, strength: ForcaMatch.FORTE },
    ]);

    ai.strengths = { 'Turma do ensaio': 'weak' };
    await patchCourse(courseId, { students: 30 });
    expect(await jobsOfTeacher()).toEqual([]);
    await patchCourse(courseId, { skills: ['Banco de dados'] });

    expect(await matchesOf(demandId)).toEqual([]);
    expect((await menu())[0].match).toBeUndefined();
    await queue.runPending();
    expect((await menu())[0].match).toEqual({
      disciplineId: String(courseId),
      strength: 'weak',
      reason: 'A turma trabalha Banco de dados.',
    });
  });

  it('a turma que mudou durante a chamada não recebe o resultado velho', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    const { reached, release } = pauseAtMatch();
    const calculation = queue.runPending();
    await reached;
    const [before] = await jobsOfTeacher();

    await patchCourse(courseId, { skills: ['Banco de dados'] });
    const [after] = await jobsOfTeacher();
    expect(after.id).not.toBe(before.id);
    // Sem isto a própria fila refaria o pedido antes da conferência
    await db.matchJob.update({
      where: { id: after.id },
      data: { nextAttemptAt: new Date(Date.now() + MINUTE) },
    });
    release();
    await calculation;

    expect(await matchesOf(demandId)).toEqual([]);
    expect(await jobsOfTeacher()).toHaveLength(1);
    await queue.runPending(at(2 * MINUTE));
    expect(await matchesOf(demandId)).toMatchObject([
      { reason: 'A turma trabalha Banco de dados.' },
    ]);
  });

  it('mudança sem pedido novo também não grava a turma velha', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    const { reached, release } = pauseAtMatch();
    const calculation = queue.runPending();
    await reached;

    await db.course.update({
      where: { id: courseId },
      data: { syllabus: 'Outro texto do docente' },
    });
    release();
    await calculation;

    expect(await matchesOf(demandId)).toEqual([]);
  });

  it('demanda publicada de novo durante a chamada descarta o resultado', async () => {
    const demandId = await publishDirect(1);
    await createCourse();
    const { reached, release } = pauseAtMatch();
    const calculation = queue.runPending();
    await reached;

    await db.$transaction((tx) => queue.demandPublished(tx, demandId));
    // Só o pedido novo mudou: a turma é a mesma
    await db.matchJob.updateMany({
      where: { demandId },
      data: { nextAttemptAt: new Date(Date.now() + MINUTE) },
    });
    release();
    await calculation;

    expect(await matchesOf(demandId)).toEqual([]);
    expect(await jobsOfTeacher()).toHaveLength(1);
  });

  it('demanda que saiu do ar durante a chamada não ganha match', async () => {
    const demandId = await publishDirect(1);
    await createCourse();
    const { reached, release } = pauseAtMatch();
    const calculation = queue.runPending();
    await reached;

    await db.demand.update({
      where: { id: demandId },
      data: { stage: EtapaSubmissao.RASCUNHO },
    });
    release();
    await calculation;

    expect(await matchesOf(demandId)).toEqual([]);
    expect(await jobsOfTeacher()).toEqual([]);
  });

  it('dois processos não repetem pedido nem indicação', async () => {
    const ids: number[] = [];
    for (let age = 1; age <= 8; age++) ids.push(await publishDirect(age));
    await createCourse();
    // Obriga os dois a trabalharem ao mesmo tempo
    let waiting = 0;
    let bothArrived = () => {};
    const both = new Promise<void>((resolve) => (bothArrived = resolve));
    ai.before = () => {
      if (++waiting === 2) bothArrived();
      return both;
    };

    await Promise.all([queue.runPending(), otherQueue.runPending()]);

    const titles = ai.matchCalls().map(({ demand }) => demand.title);
    expect(titles).toHaveLength(ids.length);
    expect(new Set(titles).size).toBe(ids.length);
    const invitations = await db.demandInvitation.findMany({
      where: { professorId: teacher.id },
    });
    expect(invitations).toHaveLength(3);
    expect(new Set(invitations.map(({ demandId }) => demandId)).size).toBe(3);
  });

  it('indica no máximo três, pelas demandas mais recentes', async () => {
    const ids: number[] = [];
    for (let age = 1; age <= 5; age++) ids.push(await publishDirect(age));
    await createCourse();

    await queue.runPending();

    expect(await invited()).toEqual(ids.slice(2));
    const shown = await menu();
    expect(shown.map(({ id }) => Number(id))).toEqual([...ids].reverse());
    expect(shown[0].invitation).toMatchObject({
      from: 'Indicação automática',
      message: `A turma trabalha ${SKILL}.`,
    });
  });

  it('indica cada demanda uma vez e respeita a do L.E.I.', async () => {
    const manual = await publishDirect(2);
    const automatic = await publishDirect(1);
    await db.demandInvitation.create({
      data: {
        demandId: manual,
        professorId: teacher.id,
        fromName: 'Ana, L.E.I.',
        message: 'Veja esta.',
      },
    });
    const courseId = await createCourse();
    await queue.runPending();
    await patchCourse(courseId, { name: 'Outro nome' });
    await queue.runPending();

    const invitations = await db.demandInvitation.findMany({
      where: { professorId: teacher.id },
      orderBy: { demandId: 'asc' },
    });
    expect(invitations).toMatchObject([
      { demandId: manual, automatic: false, message: 'Veja esta.' },
      { demandId: automatic, automatic: true },
    ]);
    expect((await menu())[0].invitation).toMatchObject({ from: 'Ana, L.E.I.' });
  });

  it('match que deixa de ser forte esconde a indicação', async () => {
    await publishDirect(1);
    const courseId = await createCourse();
    await queue.runPending();
    expect(await invited()).toHaveLength(1);

    ai.strengths = { 'Turma do ensaio': 'good' };
    await patchCourse(courseId, { skills: ['Banco de dados'] });
    expect(await invited()).toEqual([]);
    await queue.runPending();

    expect(await invited()).toEqual([]);
    expect((await menu())[0].match?.strength).toBe('good');
  });

  it('enquanto recalcula, a indicação em aberto continua ocupando a vaga', async () => {
    for (let age = 1; age <= 4; age++) await publishDirect(age);
    const courseId = await createCourse();
    await queue.runPending();

    // A nova é a primeira a ser recalculada, com as indicadas ainda na fila
    await publishDirect(5);
    await patchCourse(courseId, { name: 'Outro nome' });
    await queue.runPending();

    expect(
      await db.demandInvitation.count({ where: { professorId: teacher.id } }),
    ).toBe(3);
  });

  it('a demanda que volta ao cardápio só é comparada por quem ficou sem match', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    const other = await createTeacher();
    const theirs = await createCourse('Outra', {}, other);
    await queue.runPending();
    await db.matchJob.deleteMany();

    const setStage = (stage: EtapaSubmissao) =>
      db.demand.update({ where: { id: demandId }, data: { stage } });
    /** Quem, dos dois docentes, entra na fila quando a demanda volta. */
    const queuedOnReturn = async () => {
      await setStage(EtapaSubmissao.PUBLICADA);
      await db.$transaction((tx) => queue.menuChanged(tx, [demandId], []));
      const jobs = await db.matchJob.findMany({
        where: { demandId, professorId: { in: [teacher.id, other.id] } },
      });
      await db.matchJob.deleteMany();
      return jobs.map(({ professorId }) => professorId).sort((a, b) => a - b);
    };

    expect(await queuedOnReturn()).toEqual([]);

    // Competências trocadas com a demanda fora: o match guardado é apagado
    await setStage(EtapaSubmissao.RASCUNHO);
    await patchCourse(courseId, { skills: ['Banco de dados'] });
    expect(await queuedOnReturn()).toEqual([teacher.id]);

    await db.demandMatch.updateMany({
      where: { courseId: theirs },
      data: { promptVersion: 'anterior' },
    });
    expect(await queuedOnReturn()).toEqual([teacher.id, other.id]);
  });

  it('turma criada com a demanda fora põe o docente na fila quando ela volta', async () => {
    const demandId = await publishDirect(1);
    await createCourse();
    await queue.runPending();
    await db.demand.update({
      where: { id: demandId },
      data: { stage: EtapaSubmissao.RASCUNHO },
    });
    await createCourse('Nova');
    await db.matchJob.deleteMany();
    await db.demand.update({
      where: { id: demandId },
      data: { stage: EtapaSubmissao.PUBLICADA },
    });

    await db.$transaction((tx) => queue.menuChanged(tx, [demandId], []));

    expect(await jobsOfTeacher()).toMatchObject([{ demandId }]);
  });

  it('IA fora do ar: o cardápio responde sem match e a fila espera', async () => {
    await publishDirect(1);
    await createCourse();
    ai.before = () => {
      throw new AiProviderError('rejected', 'HTTP 400');
    };

    await queue.runPending();

    const [demand] = await menu();
    expect(demand.match).toBeUndefined();
    const [job] = await jobsOfTeacher();
    expect(job.failures).toBe(1);
    ai.before = () => {};
    await queue.runPending();
    expect(await jobsOfTeacher()).toHaveLength(1);
    await queue.runPending(at(2 * MINUTE));
    expect((await menu())[0].match).toBeDefined();
  });

  it('cardápio e detalhe nunca chamam a IA', async () => {
    const demandId = await publishDirect(1);
    await createCourse();

    await menu();
    await call('get', `/demands/${demandId}`, teacher);

    expect(ai.sent).toEqual([]);
  });

  it('sem IA configurada, nada entra na fila', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    await db.matchJob.deleteMany();
    const idle = newQueue(new AiService(db, { provider: null, prices: null }));

    await db.$transaction(async (tx) => {
      await idle.courseChanged(tx, courseId);
      await idle.demandPublished(tx, demandId);
    });

    expect(await db.matchJob.count()).toBe(0);
  });

  it('recalcular põe na fila o que existia antes de ligar a IA', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    await db.matchJob.deleteMany();

    expect(await queue.recalculateAll()).toBeGreaterThan(0);
    await queue.runPending();

    // Docentes do seed também entram no recálculo
    expect(await matchesOf(demandId)).toContainEqual(
      expect.objectContaining({ courseId }),
    );
    const idle = newQueue(new AiService(db, { provider: null, prices: null }));
    expect(await idle.recalculateAll()).toBeNull();
    expect(await db.matchJob.count()).toBe(0);
  });

  it('respostas sem uso três vezes: desiste sem gravar nada', async () => {
    const demandId = await publishDirect(1);
    await createCourse();
    ai.strengths = { 'Turma do ensaio': 'inexistente' as MatchStrength };

    for (let hour = 0; hour < 3; hour++) {
      await queue.runPending(at(hour * 60 * MINUTE));
    }

    expect(await matchesOf(demandId)).toEqual([]);
    expect(await jobsOfTeacher()).toEqual([]);
  }, 30_000);

  /** Espera até `count` pedidos estarem parados numa trava do banco. */
  async function waitForLockWaiters(count: number): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [{ waiting }] = await db.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (waiting >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Esperava ${count} pedidos parados numa trava.`);
  }

  const strongMatch = (demandId: number, courseId: number) =>
    db.demandMatch.create({
      data: {
        demandId,
        courseId,
        strength: ForcaMatch.FORTE,
        reason: 'Motivo do ensaio.',
        promptVersion: 'ensaio',
      },
    });

  const automaticInvitationsOf = (professorId: number) =>
    db.demandInvitation.findMany({
      where: { professorId, automatic: true },
      orderBy: [{ sentAt: 'asc' }, { id: 'asc' }],
    });

  it('trocar a turma recalcula também para os co-docentes', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    const coTeacher = await createTeacher();
    await db.courseProfessor.create({
      data: { courseId, professorId: coTeacher.id },
    });

    await db.$transaction((tx) => queue.courseChanged(tx, courseId));

    expect(
      await db.matchJob.findMany({
        where: { demandId, professorId: coTeacher.id },
      }),
    ).toHaveLength(1);
  });

  it('dois processos não passam de três indicações automáticas', async () => {
    const [a, b, x, y] = [
      await publishDirect(1),
      await publishDirect(2),
      await publishDirect(3),
      await publishDirect(9),
    ];
    const courseId = await createCourse();
    for (const demandId of [a, b, x, y]) await strongMatch(demandId, courseId);
    await db.demandInvitation.createMany({
      data: [a, b].map((demandId) => ({
        demandId,
        professorId: teacher.id,
        fromName: 'Indicação automática',
        message: 'Motivo do ensaio.',
        automatic: true,
      })),
    });
    // Criar a turma já enfileirou o match de todas as demandas: só o de y espera
    await db.matchJob.deleteMany({
      where: { professorId: teacher.id, demandId: { not: y } },
    });
    expect(await db.matchJob.count({ where: { demandId: y } })).toBe(1);

    // Outro processo grava a terceira indicação e segura a trava das indicações
    await raceAgainst(
      `WITH locked AS (SELECT pg_advisory_xact_lock(90))
       INSERT INTO demand_invitations
         ("demandId", "professorId", "fromName", message, automatic)
       SELECT $2, $1, 'Indicação automática', 'Motivo do ensaio.', true
       FROM locked`,
      [teacher.id, x],
      [() => otherQueue.runPending()],
    );

    const invitations = await automaticInvitationsOf(teacher.id);
    // Sem ordem: a data de x vem do relógio do banco, e a das outras, do Node
    expect(new Set(invitations.map(({ demandId }) => demandId))).toEqual(
      new Set([a, b, x]),
    );
    expect(invitations).toHaveLength(3);
    // O pedido de y foi gravado e a fila não indicou de novo
    expect(await db.matchJob.count({ where: { demandId: y } })).toBe(0);
  });

  it('publicar demanda e criar turma ao mesmo tempo não perde o par', async () => {
    const semester = (
      await db.academicCalendar.findFirstOrThrow({
        where: { isCurrent: true },
      })
    ).semester;
    let started = () => {};
    let release = () => {};
    const courseStarted = new Promise<void>((resolve) => (started = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));

    // Processo A: cria a turma, ainda sem confirmar
    const course = db.$transaction(async (tx) => {
      const created = await tx.course.create({
        data: {
          professorId: teacher.id,
          name: 'Turma em criação',
          code: randomUUID().slice(0, 8),
          semester,
          enrolledStudents: 20,
          skills: {
            create: {
              skill: {
                connectOrCreate: {
                  where: { name: SKILL },
                  create: { name: SKILL },
                },
              },
            },
          },
        },
      });
      await queue.courseChanged(tx, created.id);
      started();
      await released;
      return created.id;
    });
    await courseStarted;

    // Processo B: publica a demanda enquanto A ainda não confirmou
    const publish = db.$transaction(async (tx) => {
      const demand = await tx.demand.create({ data: demandData(1) });
      await queue.demandPublished(tx, demand.id);
      return demand.id;
    });
    try {
      await waitForLockWaiters(1);
    } finally {
      release();
    }
    const [courseId, demandId] = await Promise.all([course, publish]);

    expect(
      await db.matchJob.findMany({
        where: { demandId, professorId: teacher.id },
      }),
    ).toHaveLength(1);
    expect(await db.course.count({ where: { id: courseId } })).toBe(1);
  });

  it('mostra no máximo três indicações automáticas abertas', async () => {
    const courseId = await createCourse();
    for (let age = 1; age <= 4; age++) {
      const demandId = await publishDirect(age);
      await strongMatch(demandId, courseId);
      await db.demandInvitation.create({
        data: {
          demandId,
          professorId: teacher.id,
          fromName: 'Indicação automática',
          message: 'Motivo do ensaio.',
          automatic: true,
        },
      });
    }
    const all = (await automaticInvitationsOf(teacher.id)).map(({ id }) => id);

    const visible = await db.$transaction((tx) =>
      visibleAutomaticInvitations(tx, teacher.id, [ForcaMatch.FORTE]),
    );

    expect([...visible]).toEqual(all.slice(0, 3));
  });

  it('não indica de novo a demanda que o próprio docente já levou e encerrou', async () => {
    const demandId = await publishDirect(1);
    const courseId = await createCourse();
    await strongMatch(demandId, courseId);
    await db.demandInvitation.create({
      data: {
        demandId,
        professorId: teacher.id,
        fromName: 'Indicação automática',
        message: 'Motivo do ensaio.',
        automatic: true,
      },
    });
    const project = await db.project.create({
      data: { demandId, courseId, title: 'Projeto encerrado do ensaio' },
    });
    await db.projectMilestone.create({
      data: {
        projectId: project.id,
        step: EtapaProjeto.ENCERRAMENTO,
        dueAt: new Date('2026-06-01'),
        doneAt: new Date('2026-06-02'),
      },
    });

    const visible = await db.$transaction((tx) =>
      visibleAutomaticInvitations(tx, teacher.id, [ForcaMatch.FORTE]),
    );

    expect(visible.size).toBe(0);
  });

  it('grava 30 mil pares de uma vez, na ordem da lista', async () => {
    const DEMANDS = 200;
    const TEACHERS = 150;
    // Sem as competências: `createMany` não aceita escrita aninhada
    await db.demand.createMany({
      data: Array.from({ length: DEMANDS }, (_, index) => ({
        partnerId: organization.partnerId,
        title: `${MARK} carga ${index}`,
        problem: 'O caderno se perde.',
        description: 'Os livros somem.',
        affectedAudience: 'Leitores',
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: new Date(Date.UTC(2026, 0, 1 + index)),
      })),
    });
    const demandIds = (
      await db.demand.findMany({
        where: { title: { startsWith: `${MARK} carga` } },
        orderBy: { id: 'asc' },
        select: { id: true },
      })
    ).map(({ id }) => id);
    const teachers: number[] = [];
    for (let index = 0; index < TEACHERS; index++) {
      teachers.push((await createTeacher()).id);
    }
    const pairs = demandIds.flatMap((demandId) =>
      teachers.map((professorId) => ({ demandId, professorId })),
    );
    expect(pairs).toHaveLength(DEMANDS * TEACHERS);

    try {
      await db.$transaction((tx) => requestMatchJobs(tx, pairs));
      const jobs = await db.matchJob.findMany({
        where: { demandId: { in: demandIds } },
        orderBy: { id: 'asc' },
        select: { demandId: true, professorId: true },
      });

      expect(jobs).toEqual(pairs);
      await db.matchJob.updateMany({ data: { failures: 3 } });
      await db.$transaction((tx) => requestMatchJobs(tx, pairs.slice(0, 5)));
      expect(
        await db.matchJob.count({
          where: { demandId: { in: demandIds }, failures: 0 },
        }),
      ).toBe(5);
    } finally {
      await db.professor.deleteMany({ where: { id: { in: teachers } } });
    }
  }, 120_000);

  describe('vagas, saída de conta e avisos', () => {
    const emailOf = async (as: Teacher) =>
      (
        await db.professor.findUniqueOrThrow({
          where: { id: as.id },
          select: { user: { select: { email: true } } },
        })
      ).user.email;

    async function propose(
      demandId: number,
      courseId: number,
      as = teacher,
    ): Promise<number> {
      const { status, body } = await call('post', '/projects/proposals', as, {
        demandId,
        courseId,
      });
      expect(status).toBe(201);
      return Number((body as { id: string | number }).id);
    }

    async function accept(projectId: number): Promise<void> {
      const { status } = await call(
        'post',
        `/org-portal/proposals/${projectId}/accept`,
        organization,
      );
      expect(status).toBe(200);
    }

    const deleteTeacher = async (as = teacher) => {
      const { status } = await call('post', '/account/me/delete', as, {
        typedEmail: await emailOf(as),
      });
      expect(status).toBe(204);
    };

    const deleteOrganization = async () => {
      const { user } = await db.partner.findUniqueOrThrow({
        where: { id: organization.partnerId },
        select: { user: { select: { email: true } } },
      });
      const { status } = await call(
        'post',
        '/org-portal/account/delete',
        organization,
        { typedEmail: user!.email },
      );
      expect(status).toBe(204);
    };

    const invite = async (courseId: number, colleague: Teacher) => {
      const { status } = await call(
        'post',
        `/disciplines/${courseId}/co-teachers`,
        teacher,
        { email: await emailOf(colleague) },
      );
      expect(status).toBe(201);
    };

    /** Quatro demandas e uma turma: indicadas as três mais recentes. */
    async function fourDemands() {
      const ids: number[] = [];
      for (let age = 1; age <= 4; age++) ids.push(await publishDirect(age));
      const courseId = await createCourse();
      await queue.runPending();
      expect(await invited()).toEqual(ids.slice(1));
      return { ids, courseId };
    }

    const invitedIds = async (professorId: number) =>
      (
        await db.demandInvitation.findMany({
          where: { professorId, automatic: true },
          orderBy: { demandId: 'asc' },
        })
      ).map(({ demandId }) => demandId);

    const jobsFor = (demandId: number) =>
      db.matchJob.findMany({ where: { demandId } });

    const runs = (where: object) =>
      db.aiRun.findMany({ where, orderBy: { id: 'asc' } });

    const expectErased = (found: Awaited<ReturnType<typeof runs>>) => {
      expect(found.length).toBeGreaterThan(0);
      for (const run of found) {
        expect(run).toMatchObject({
          input: {},
          output: null,
          rawOutput: null,
          error: null,
          model: 'fake',
          inputTokens: 1,
          outputTokens: 1,
        });
      }
    };

    /** Pergunta respondida e já traduzida. */
    async function answered(demandId: number, as = teacher): Promise<number> {
      await call('post', `/demands/${demandId}/questions`, as, {
        text: 'Como é o sinal?',
      });
      const { id } = await db.demandQuestion.findFirstOrThrow({
        where: { demandId },
        orderBy: { id: 'desc' },
      });
      await answer(demandId, id, 'Só pega no celular.');
      return id;
    }

    async function answer(demandId: number, questionId: number, text: string) {
      const { status } = await call(
        'post',
        `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
        organization,
        { text },
      );
      expect(status).toBe(201);
    }

    const translate = () => app.get(TechnicalTextQueue).runPending();

    const technicalText = async (questionId: number) =>
      (
        await db.demandQuestion.findUniqueOrThrow({
          where: { id: questionId },
        })
      ).technicalText;

    it('demanda sem lugar não é comparada com turma nova', async () => {
      const demandId = await publishDirect(1);
      const other = await createTeacher();
      const courseId = await createCourse('Outra', {}, other);
      await queue.runPending();
      await accept(await propose(demandId, courseId, other));

      await createCourse();

      expect(await jobsOfTeacher()).toEqual([]);
    });

    it('levar a demanda para a turma preenche a vaga na hora, sem chamar a IA', async () => {
      const { ids, courseId } = await fourDemands();
      const calls = ai.sent.length;

      await propose(ids[3], courseId);

      expect(await invited()).toEqual(ids.slice(0, 3));
      expect(ai.sent).toHaveLength(calls);
    });

    it('demanda que sai do cardápio pela turma de outro passa a vaga adiante', async () => {
      const other = await createTeacher();
      const theirs = await createCourse('Outra', {}, other);
      const { ids } = await fourDemands();
      const calls = ai.sent.length;

      await accept(await propose(ids[3], theirs, other));

      expect(await invited()).toEqual(ids.slice(0, 3));
      expect(ai.sent).toHaveLength(calls);
    });

    it('turma apagada passa a vaga para o match forte de outra turma', async () => {
      const ids: number[] = [];
      for (let age = 1; age <= 4; age++) ids.push(await publishDirect(age));
      const first = await createCourse('Primeira');
      const second = await createCourse('Segunda');
      await queue.runPending();
      await db.demandMatch.deleteMany({
        where: { courseId: second, demandId: ids[3] },
      });
      expect(await invited()).toEqual(ids.slice(1));

      const { status } = await call('delete', `/disciplines/${first}`, teacher);

      expect(status).toBe(204);
      expect(await invitedIds(teacher.id)).toEqual(ids);
      expect(await invited()).toEqual(ids.slice(0, 3));
    });

    it('co-docente convidado entra na fila; removido perde o que vinha da turma', async () => {
      const { ids, courseId } = await fourDemands();
      const colleague = await createTeacher();

      await invite(courseId, colleague);

      expect(await invitedIds(colleague.id)).toEqual(ids.slice(1));
      expect(
        await db.matchJob.count({
          where: { professorId: colleague.id, demandId: { in: ids } },
        }),
      ).toBe(4);
      expect((await menu(colleague))[0].match).toBeDefined();

      const { status } = await call(
        'delete',
        `/disciplines/${courseId}/co-teachers/${await emailOf(colleague)}`,
        teacher,
      );

      expect(status).toBe(200);
      expect(
        (await menu(colleague)).filter((d) => d.match || d.invitation),
      ).toEqual([]);
      expect(
        await db.matchJob.count({ where: { professorId: colleague.id } }),
      ).toBe(0);
      expect(await invited()).toEqual(ids.slice(1));
    });

    it('combinação que enfraquece passa a vaga adiante, também para o co-docente', async () => {
      const { ids, courseId } = await fourDemands();
      const colleague = await createTeacher();
      await invite(courseId, colleague);
      await db.matchJob.deleteMany();
      ai.strengths['Turma do ensaio'] = 'weak';
      await requestMatchJobs(db, [
        { demandId: ids[3], professorId: teacher.id },
      ]);

      await queue.runPending();

      expect(await invited()).toEqual(ids.slice(0, 3));
      expect(await invitedIds(colleague.id)).toEqual(ids);
    });

    it.each([
      [
        'a organização desiste',
        async (projectId: number) => {
          const { status } = await call(
            'post',
            `/org-portal/projects/${projectId}/withdraw`,
            organization,
          );
          expect(status).toBe(200);
        },
      ],
      [
        'o docente desiste',
        async (projectId: number, by: Teacher) => {
          const response = await request(app.getHttpServer())
            .delete(`/projects/${projectId}/withdraw`)
            .set('Authorization', `Bearer ${by.token}`);
          expect(response.status).toBe(204);
        },
      ],
      [
        'o projeto encerra',
        async (projectId: number, by: Teacher) => {
          await db.project.update({
            where: { id: projectId },
            data: { stage: 'REGISTRADA' },
          });
          await db.projectMilestone.updateMany({
            where: { projectId, step: { not: EtapaProjeto.ENCERRAMENTO } },
            data: { doneAt: new Date() },
          });
          const { status } = await call(
            'patch',
            `/projects/${projectId}/milestones/closing`,
            by,
            { outcome: { summary: 'Entregue.', adoption: 'in_use' } },
          );
          expect(status).toBe(200);
        },
      ],
      [
        'o docente exclui a conta',
        async (_projectId: number, by: Teacher) => deleteTeacher(by),
      ],
    ])(
      'quando %s, a demanda volta à fila e a indicação sai do match já calculado',
      async (_case, free) => {
        const demandId = await publishDirect(1);
        const courseId = await createCourse();
        await queue.runPending();
        const other = await createTeacher();
        const theirs = await createCourse('Outra', {}, other);
        await queue.runPending();
        const projectId = await propose(demandId, theirs, other);
        await accept(projectId);
        expect(await invited()).toEqual([]);
        // Enquanto está fora, a turma nova fica sem comparação com ela
        const late = await createCourse('Tardia');
        expect(await jobsFor(demandId)).toEqual([]);

        await free(projectId, other);

        expect(
          (await jobsFor(demandId)).map((job) => job.professorId),
        ).toContain(teacher.id);
        expect(await invited()).toEqual([demandId]);
        await queue.runPending();
        expect(
          (await matchesOf(demandId)).map((match) => match.courseId),
        ).toEqual(expect.arrayContaining([courseId, late]));
      },
    );

    it('limite aumentado devolve a demanda à fila', async () => {
      const taken = await publishDirect(1);
      const demandId = await publishDirect(2);
      const other = await createTeacher();
      const theirs = await createCourse('Outra', {}, other);
      // Sem limite, uma turma ocupa só a própria demanda; com 1, todas
      await accept(await propose(taken, theirs, other));
      await queue.runPending();
      await db.matchJob.deleteMany();

      const { status } = await call(
        'post',
        '/org-portal/account/class-limit',
        organization,
        { classLimit: 2 },
      );

      expect(status).toBe(204);
      expect((await jobsFor(taken)).length).toBeGreaterThan(0);
      expect(await jobsFor(demandId)).toEqual([]);
    });

    it('vaga tomada entre duas tentativas: não chama de novo nem pausa a cota', async () => {
      const demandId = await publishDirect(1);
      await createCourse();
      const other = await createTeacher();
      const theirs = await createCourse('Outra', {}, other);
      await db.matchJob.deleteMany({ where: { professorId: other.id } });
      let calls = 0;
      ai.before = async (step, raw) => {
        if (step !== 'match' || !raw.includes(MARK)) return;
        calls += 1;
        await accept(await propose(demandId, theirs, other));
        throw new AiProviderError('unavailable', 'HTTP 503');
      };
      const quota = new AiQuota();
      const alone = new MatchQueue(
        db,
        app.get(MatchService),
        app.get(AiService),
        app.get(Notices),
        app.get(InvitationThreshold),
        quota,
      );

      await alone.runPending();

      expect(calls).toBe(1);
      expect(await jobsFor(demandId)).toEqual([]);
      expect(quota.resetAtMs).toBe(0);
    });

    it('vaga tomada durante a chamada: o par não é gravado', async () => {
      const demandId = await publishDirect(1);
      await createCourse();
      const other = await createTeacher();
      const theirs = await createCourse('Outra', {}, other);
      await db.matchJob.deleteMany({ where: { professorId: other.id } });
      const { reached, release } = pauseAtMatch();
      const running = queue.runPending();
      await reached;

      await accept(await propose(demandId, theirs, other));
      release();
      await running;

      expect(await matchesOf(demandId)).toEqual([]);
      expect(await invited()).toEqual([]);
    });

    it('resposta editada entre duas tentativas: a versão velha não é pedida de novo', async () => {
      const demandId = await publishDirect(1);
      const questionId = await answered(demandId);
      ai.before = async (step) => {
        if (step !== 'translation') return;
        ai.before = () => {};
        await answer(demandId, questionId, 'No celular, e mal.');
        throw new AiProviderError('unavailable', 'HTTP 503');
      };

      await translate();

      expect(
        ai.sent
          .filter(({ step }) => step === 'translation')
          .map(({ raw }) => (JSON.parse(raw) as { answer: string }).answer),
      ).toEqual(['Só pega no celular.', 'No celular, e mal.']);
    });

    describe('o docente sai', () => {
      it('apaga o que é dele, deixa o do colega e não o põe mais na fila', async () => {
        const demandId = await publishDirect(1);
        const solo = await createCourse('Sozinho');
        const shared = await createCourse('Dividida');
        const colleague = await createTeacher();
        await invite(shared, colleague);
        await queue.runPending();
        // Turma com projeto fica no histórico, anonimizada
        await db.project.create({
          data: {
            demandId,
            courseId: solo,
            title: 'Antigo',
            stage: 'DESISTIDA',
          },
        });
        const questionId = await answered(demandId);
        await translate();
        await requestMatchJobs(db, [{ demandId, professorId: teacher.id }]);
        const mine = { professorId: teacher.id, demandId };
        const colleagueRuns = { professorId: colleague.id, demandId };

        await deleteTeacher();

        expect(
          await db.matchJob.count({ where: { professorId: teacher.id } }),
        ).toBe(0);
        expect(await invitedIds(teacher.id)).toEqual([]);
        expect(
          (await matchesOf(demandId)).map((match) => match.courseId),
        ).toEqual([shared]);
        expect(await invitedIds(colleague.id)).toEqual([demandId]);
        expectErased(await runs(mine));
        expectErased(await runs({ demandId, kind: 'TRADUCAO' }));
        for (const run of await runs(colleagueRuns)) {
          expect(run.input).not.toEqual({});
        }
        expect(await technicalText(questionId)).toBeNull();

        await queue.recalculateAll();
        await db.$transaction((tx) => queue.courseChanged(tx, shared));
        expect(
          await db.matchJob.count({ where: { professorId: teacher.id } }),
        ).toBe(0);
        expect(
          await db.matchJob.count({ where: { professorId: colleague.id } }),
        ).toBeGreaterThan(0);
      });

      it('durante o match: nada é gravado e o texto da chamada some', async () => {
        const demandId = await publishDirect(1);
        await createCourse();
        const { reached, release } = pauseAtMatch();
        const running = queue.runPending();
        await reached;

        await deleteTeacher();
        release();
        await running;

        expect(await matchesOf(demandId)).toEqual([]);
        expect(
          await db.demandInvitation.count({
            where: { professorId: teacher.id },
          }),
        ).toBe(0);
        expectErased(await runs({ professorId: teacher.id, demandId }));
      });

      it('enquanto o match grava: a exclusão espera e apaga o que foi gravado', async () => {
        const demandId = await publishDirect(1);
        await createCourse();
        await db.matchJob.deleteMany({
          where: { demandId: { not: demandId } },
        });

        // Quem quer que esteja gravando o match para aqui
        await raceAgainst<unknown>(
          'LOCK TABLE demand_matches IN SHARE MODE',
          [],
          [() => queue.runPending(), () => deleteTeacher()],
        );

        expect(await matchesOf(demandId)).toEqual([]);
        expect(await invitedIds(teacher.id)).toEqual([]);
        expectErased(await runs({ professorId: teacher.id, demandId }));
      });

      it('durante a versão técnica: o texto da chamada some', async () => {
        const demandId = await publishDirect(1);
        await answered(demandId);
        ai.before = async (step) => {
          if (step !== 'translation') return;
          ai.before = () => {};
          await deleteTeacher();
        };

        await translate();

        expectErased(await runs({ demandId, kind: 'TRADUCAO' }));
      });
    });

    describe('a organização sai', () => {
      it('passa a vaga das indicações dela para as de outra organização', async () => {
        const second = await createOrganization();
        const other = await db.demand.create({
          data: { ...demandData(0), partnerId: second.partnerId },
        });
        const ids: number[] = [];
        for (let age = 1; age <= 3; age++) ids.push(await publishDirect(age));
        await createCourse();
        await queue.runPending();
        expect(await invitedIds(teacher.id)).toEqual(ids);

        await deleteOrganization();

        expect(await invitedIds(teacher.id)).toEqual([other.id]);
        await db.demand.delete({ where: { id: other.id } });
      });

      it('apaga pedidos, matches, indicações e as versões sem turma aceita', async () => {
        const free = await publishDirect(1);
        const linked = await publishDirect(2);
        const courseId = await createCourse();
        await queue.runPending();
        const unread = await answered(free);
        const read = await answered(linked);
        await translate();
        expect(await technicalText(unread)).not.toBeNull();
        await db.demand.updateMany({
          where: { id: { in: [free, linked] } },
          data: { anonymousDescription: 'Os livros somem.' },
        });
        await accept(await propose(linked, courseId));
        const pending = await answered(free);
        await requestMatchJobs(db, [
          { demandId: free, professorId: teacher.id },
        ]);
        const ofThese = { demandId: { in: [free, linked] } };

        await deleteOrganization();

        expect(await db.matchJob.count({ where: ofThese })).toBe(0);
        expect(await db.demandMatch.count({ where: ofThese })).toBe(0);
        expect(await db.demandInvitation.count({ where: ofThese })).toBe(0);
        expect(
          await db.technicalTextJob.count({ where: { questionId: pending } }),
        ).toBe(0);
        expect(await technicalText(unread)).toBeNull();
        expect(await technicalText(read)).not.toBeNull();
        expect(
          await db.demand.count({
            where: {
              partnerId: organization.partnerId,
              anonymousDescription: { not: null },
            },
          }),
        ).toBe(0);
        expectErased(
          await runs({ ...ofThese, kind: { in: ['MATCH', 'TRADUCAO'] } }),
        );
      });

      it('última turma encerrada depois da saída apaga a versão que sobrou', async () => {
        const demandId = await publishDirect(1);
        const courseId = await createCourse();
        const questionId = await answered(demandId);
        await translate();
        const projectId = await propose(demandId, courseId);
        await accept(projectId);
        await deleteOrganization();
        expect(await technicalText(questionId)).not.toBeNull();

        const response = await request(app.getHttpServer())
          .delete(`/projects/${projectId}/withdraw`)
          .set('Authorization', `Bearer ${teacher.token}`);

        expect(response.status).toBe(204);
        expect(await technicalText(questionId)).toBeNull();
      });

      it('durante o match: nada é gravado e o texto da chamada some', async () => {
        const demandId = await publishDirect(1);
        await createCourse();
        const { reached, release } = pauseAtMatch();
        const running = queue.runPending();
        await reached;

        await deleteOrganization();
        release();
        await running;

        expect(await matchesOf(demandId)).toEqual([]);
        expectErased(await runs({ demandId, kind: 'MATCH' }));
      });

      it('durante a versão técnica: nada é gravado e o texto some', async () => {
        const demandId = await publishDirect(1);
        const questionId = await answered(demandId);
        ai.before = async (step) => {
          if (step !== 'translation') return;
          ai.before = () => {};
          await deleteOrganization();
        };

        await translate();

        expect(await technicalText(questionId)).toBeNull();
        expectErased(await runs({ demandId, kind: 'TRADUCAO' }));
      });
    });

    describe('proposta e indicação ao mesmo tempo', () => {
      it('duas propostas juntas não passam de três indicações', async () => {
        const second = await createOrganization();
        const ids: number[] = [];
        for (let age = 1; age <= 4; age++) ids.push(await publishDirect(age));
        const theirs = (
          await db.demand.create({
            data: { ...demandData(5), partnerId: second.partnerId },
          })
        ).id;
        ids.push(await publishDirect(0));
        const courseId = await createCourse();
        await queue.runPending();
        expect(await invitedIds(teacher.id)).toEqual(
          [ids[2], ids[3], theirs].sort((a, b) => a - b),
        );

        // As duas transações param antes de gravar a indicação
        await raceAgainst(
          'LOCK TABLE demand_invitations IN SHARE MODE',
          [],
          [() => propose(ids[3], courseId), () => propose(theirs, courseId)],
        );

        // As duas levadas ficam no histórico; abertas, três
        expect(await invitedIds(teacher.id)).toEqual(
          [ids[0], ids[1], ids[2], ids[3], theirs].sort((a, b) => a - b),
        );
        const open = await visibleAutomaticInvitations(db, teacher.id, [
          ForcaMatch.FORTE,
        ]);
        expect(open.size).toBe(3);
        await db.demand.delete({ where: { id: theirs } }).catch(() => {});
        await db.project.deleteMany({
          where: { demand: { partnerId: second.partnerId } },
        });
        await db.demand.deleteMany({
          where: { partnerId: second.partnerId },
        });
      });

      it('proposta durante a gravação do match não deixa a demanda indicada', async () => {
        const demandId = await publishDirect(1);
        const courseId = await createCourse();

        await raceAgainst<unknown>(
          'LOCK TABLE demand_invitations IN SHARE MODE',
          [],
          [() => queue.runPending(), () => propose(demandId, courseId)],
        );

        expect(
          await visibleAutomaticInvitations(db, teacher.id, [ForcaMatch.FORTE]),
        ).toEqual(new Set());
        const [mine] = await menu();
        expect(mine.invitation).toBeUndefined();
      });
    });

    describe('a versão técnica de quem saiu', () => {
      const translated = () =>
        ai.sent.filter(({ step }) => step === 'translation');

      const questionOf = (id: number) =>
        db.demandQuestion.findUniqueOrThrow({ where: { id } });

      const jobsOfQuestion = (questionId: number) =>
        db.technicalTextJob.count({ where: { questionId } });

      /** Docente com turma e pergunta respondida: a conta é anonimizada. */
      async function askedAndAnswered() {
        const demandId = await publishDirect(1);
        await createCourse();
        const questionId = await answered(demandId);
        return { demandId, questionId };
      }

      it('a saída apaga o pedido e a versão, e deixa pergunta e resposta', async () => {
        const { demandId, questionId: done } = await askedAndAnswered();
        await translate();
        const pending = await answered(demandId);
        expect(await technicalText(done)).not.toBeNull();
        expect(await jobsOfQuestion(pending)).toBe(1);

        await deleteTeacher();

        expect(await jobsOfQuestion(pending)).toBe(0);
        expect(await questionOf(done)).toMatchObject({
          text: 'Como é o sinal?',
          answerText: 'Só pega no celular.',
          technicalText: null,
        });
      });

      it('resposta editada depois não manda a pergunta à IA', async () => {
        const { demandId, questionId } = await askedAndAnswered();
        await translate();
        await deleteTeacher();
        const before = translated().length;

        await answer(demandId, questionId, 'No celular, e mal.');

        expect(await jobsOfQuestion(questionId)).toBe(0);
        await translate();
        expect(translated()).toHaveLength(before);
      });

      it('pedido que sobrou na fila não vai à IA', async () => {
        const { questionId } = await askedAndAnswered();
        await deleteTeacher();
        await db.technicalTextJob.create({ data: { questionId } });

        await translate();

        expect(translated()).toEqual([]);
        expect(await jobsOfQuestion(questionId)).toBe(0);
      });

      it('saída durante a tradução: nada é gravado', async () => {
        const { demandId, questionId } = await askedAndAnswered();
        ai.before = async (step) => {
          if (step !== 'translation') return;
          ai.before = () => {};
          await deleteTeacher();
        };

        await translate();

        expect(translated()).toHaveLength(1);
        expect(await technicalText(questionId)).toBeNull();
        expectErased(await runs({ demandId, kind: 'TRADUCAO' }));
      });
    });

    describe('saída e mudança de turma ao mesmo tempo', () => {
      /** Segura as indicações e solta com os dois pedidos já parados. */
      const together = (
        first: () => Promise<unknown>,
        second: () => Promise<unknown>,
      ) => raceAgainst('SELECT pg_advisory_xact_lock(90)', [], [first, second]);

      const removeCourse = async (courseId: number, as = teacher) => {
        const { status } = await call('delete', `/disciplines/${courseId}`, as);
        expect(status).toBe(204);
      };

      const leftOfOrganization = async () => {
        const demand = { partnerId: organization.partnerId };
        return [
          await db.matchJob.count({ where: { demand } }),
          await db.demandMatch.count({ where: { demand } }),
          await db.demandInvitation.count({
            where: { demand, automatic: true },
          }),
        ];
      };

      async function matchedCourse(): Promise<number> {
        await publishDirect(1);
        const courseId = await createCourse();
        await queue.runPending();
        return courseId;
      }

      it('a organização sai enquanto o docente edita a turma', async () => {
        const courseId = await matchedCourse();

        await together(deleteOrganization, () =>
          patchCourse(courseId, { name: 'Outro nome' }),
        );

        expect(await leftOfOrganization()).toEqual([0, 0, 0]);
      }, 30_000);

      it('a organização sai enquanto o docente apaga a turma', async () => {
        const courseId = await matchedCourse();

        await together(deleteOrganization, () => removeCourse(courseId));

        expect(await leftOfOrganization()).toEqual([0, 0, 0]);
      }, 30_000);

      it('a organização sai enquanto o docente apaga a turma com match na fila', async () => {
        await publishDirect(1);
        const courseId = await createCourse();

        await together(deleteOrganization, () => removeCourse(courseId));

        expect(await leftOfOrganization()).toEqual([0, 0, 0]);
      }, 30_000);

      it('turma criada durante a saída da organização não a põe na fila', async () => {
        await matchedCourse();
        const other = await createTeacher();

        await together(deleteOrganization, () =>
          createCourse('Nova', {}, other),
        );

        expect(await leftOfOrganization()).toEqual([0, 0, 0]);
      }, 30_000);

      /**
       * A saída do docente devolve a demanda ao cardápio e pede de novo o match
       * do colega, que ainda tem um pedido na fila.
       */
      async function leavingWithColleagueQueued(
        colleagueCourse: (colleague: Teacher) => Promise<number>,
      ) {
        await db.partner.update({
          where: { id: organization.partnerId },
          data: { classLimit: 1 },
        });
        const course = await createCourse();
        const colleague = await createTeacher();
        const theirs = await colleagueCourse(colleague);
        const demandId = await publishDirect(1);
        await db.matchJob.deleteMany();
        await requestMatchJobs(db, [{ demandId, professorId: colleague.id }]);
        await accept(await propose(demandId, course));
        return { colleague, theirs, demandId };
      }

      it('o docente sai enquanto o colega apaga a turma com match na fila', async () => {
        const { colleague, theirs } = await leavingWithColleagueQueued((as) =>
          createCourse('Do colega', {}, as),
        );

        await together(
          () => deleteTeacher(),
          () => removeCourse(theirs, colleague),
        );

        expect(
          await db.matchJob.count({ where: { professorId: colleague.id } }),
        ).toBe(0);
      }, 30_000);

      it('o docente sai enquanto um co-docente com match na fila é removido', async () => {
        const owner = await createTeacher();
        let email = '';
        const { colleague, theirs } = await leavingWithColleagueQueued(
          async (co) => {
            const courseId = await createCourse('Dividida', {}, owner);
            email = await emailOf(co);
            const { status } = await call(
              'post',
              `/disciplines/${courseId}/co-teachers`,
              owner,
              { email },
            );
            expect(status).toBe(201);
            return courseId;
          },
        );

        await together(
          () => deleteTeacher(),
          async () => {
            const { status } = await call(
              'delete',
              `/disciplines/${theirs}/co-teachers/${email}`,
              owner,
            );
            expect(status).toBe(200);
          },
        );

        expect(
          await db.matchJob.count({ where: { professorId: colleague.id } }),
        ).toBe(0);
      }, 30_000);
    });

    it('demanda que volta ao cardápio não é indicada a quem saiu da turma mantida', async () => {
      await db.partner.update({
        where: { id: organization.partnerId },
        data: { classLimit: 1 },
      });
      const demandId = await publishDirect(1);
      const shared = await createCourse('Dividida');
      const colleague = await createTeacher();
      await invite(shared, colleague);
      await queue.runPending();
      const other = await createTeacher();
      const theirs = await createCourse('Outra', {}, other);
      await deleteTeacher();
      const projectId = await propose(demandId, theirs, other);
      await accept(projectId);

      const { status } = await call(
        'delete',
        `/projects/${projectId}/withdraw`,
        other,
      );

      expect(status).toBe(204);
      expect(await invitedIds(colleague.id)).toEqual([demandId]);
      expect(await invitedIds(teacher.id)).toEqual([]);
    });

    it('turma editada sem IA passa a vaga para o match forte de outra turma', async () => {
      const ids: number[] = [];
      for (let age = 1; age <= 4; age++) ids.push(await publishDirect(age));
      const first = await createCourse('Primeira');
      const second = await createCourse('Segunda');
      await queue.runPending();
      await db.demandMatch.deleteMany({
        where: { courseId: second, demandId: ids[3] },
      });
      expect(await invited()).toEqual(ids.slice(1));
      const offline = jest
        .spyOn(app.get(AiService), 'isAvailable', 'get')
        .mockReturnValue(false);

      await patchCourse(first, { name: 'Outro nome' });
      offline.mockRestore();

      expect(await invited()).toEqual(ids.slice(0, 3));
    });

    it('match de que a fila desiste libera a vaga para a próxima demanda', async () => {
      const { ids, courseId } = await fourDemands();
      ai.before = (step, raw) => {
        ai.garbled = step === 'match' && raw.includes(`${MARK} 4"`);
      };
      await patchCourse(courseId, { name: 'Outro nome' });

      for (let hour = 0; hour < 3; hour++) {
        await queue.runPending(at(hour * 60 * MINUTE));
      }

      expect(await jobsOfTeacher()).toEqual([]);
      expect(await invited()).toEqual(ids.slice(0, 3));
    }, 30_000);

    describe('limiar do match', () => {
      let replaced: { restore(): void } | undefined;

      const acceptFrom = (strength: 'strong' | 'good') => {
        replaced?.restore();
        replaced = jest.replaceProperty(
          app.get(InvitationThreshold),
          'strengths',
          strength === 'good'
            ? [ForcaMatch.FORTE, ForcaMatch.BOA]
            : [ForcaMatch.FORTE],
        );
      };

      afterEach(() => {
        replaced?.restore();
        replaced = undefined;
      });

      const matchOf = (
        demandId: number,
        courseId: number,
        strength: ForcaMatch,
        reason: string,
      ) =>
        db.demandMatch.create({
          data: {
            demandId,
            courseId,
            strength,
            reason,
            promptVersion: 'ensaio',
          },
        });

      const refill = () =>
        db.$transaction((tx) => queue.refill(tx, [teacher.id]));

      it('por padrão o match bom não gera indicação', async () => {
        ai.strengths = { 'Turma do ensaio': 'good' };
        await publishDirect(1);
        await createCourse();

        await queue.runPending();

        expect(app.get(InvitationThreshold).strengths).toEqual([
          ForcaMatch.FORTE,
        ]);
        expect(await invitedIds(teacher.id)).toEqual([]);
      });

      it('com good indica o match bom, que some com strong e volta com good', async () => {
        acceptFrom('good');
        ai.strengths = { 'Turma do ensaio': 'good' };
        const demandId = await publishDirect(1);
        await createCourse();

        await queue.runPending();

        expect(await invited()).toEqual([demandId]);
        acceptFrom('strong');
        expect(await invited()).toEqual([]);
        acceptFrom('good');
        expect(await invited()).toEqual([demandId]);
      });

      it('com good os fortes ocupam as vagas antes dos bons, mesmo mais antigos', async () => {
        acceptFrom('good');
        const ids: number[] = [];
        for (let age = 1; age <= 5; age++) ids.push(await publishDirect(age));
        const first = await createCourse();
        const second = await createCourse('Outra turma');
        await db.matchJob.deleteMany();
        await matchOf(ids[0], first, ForcaMatch.BOA, 'Motivo bom.');
        await matchOf(ids[0], second, ForcaMatch.FORTE, 'Motivo forte.');
        await matchOf(ids[1], first, ForcaMatch.FORTE, 'Motivo forte.');
        for (const demandId of ids.slice(2)) {
          await matchOf(demandId, first, ForcaMatch.BOA, 'Motivo bom.');
        }

        await refill();
        await refill();

        const invitations = await automaticInvitationsOf(teacher.id);
        expect(
          invitations.map(({ demandId, message }) => [demandId, message]),
        ).toEqual([
          [ids[1], 'Motivo forte.'],
          [ids[0], 'Motivo forte.'],
          [ids[4], 'Motivo bom.'],
        ]);
      });
    });

    describe('e-mail da indicação', () => {
      const SUBJECT = 'Uma demanda combina com a sua turma';

      // Os avisos dos outros testes encheriam o lote do envio
      beforeEach(async () => {
        await db.emailNotice.deleteMany();
      });

      async function send() {
        const email = await emailOf(teacher);
        mails.length = 0;
        await app.get(NoticeDispatcher).sendPending();
        return mails.filter((mail) => mail.to === email);
      }

      it('um por indicação, com link para a demanda, sem repetir', async () => {
        const demandId = await publishDirect(1);
        await createCourse();
        await queue.runPending();
        await queue.recalculateAll();
        await queue.runPending();

        const sent = await send();

        expect(sent.map((mail) => mail.subject)).toEqual([SUBJECT]);
        expect(sent[0].text).toContain(
          `http://plei.invalid/cardapio/${demandId}`,
        );
        expect(sent[0].text).not.toContain('L.E.I.');
        expect(await send()).toEqual([]);
      });

      const noticesOfTeacher = () =>
        db.emailNotice.findMany({
          where: { kind: 'automatic_invitation' },
          select: { attempts: true, sentAt: true, failedAt: true },
        });

      it('com o match sendo refeito, espera sem gastar tentativa e envia depois', async () => {
        await publishDirect(1);
        const courseId = await createCourse();
        await queue.runPending();
        await patchCourse(courseId, { skills: ['Banco de dados'] });

        expect(await send()).toEqual([]);
        expect(await noticesOfTeacher()).toEqual([
          { attempts: 0, sentAt: null, failedAt: null },
        ]);

        await queue.runPending();
        mails.length = 0;
        await app.get(NoticeDispatcher).sendPending(at(MATCH_WAIT_MS + MINUTE));

        expect(mails.map((mail) => mail.subject)).toEqual([SUBJECT]);
      });

      it('se o match refeito sai mais fraco, o aviso é descartado', async () => {
        await publishDirect(1);
        const courseId = await createCourse();
        await queue.runPending();
        ai.strengths = { 'Turma do ensaio': 'good' };
        await patchCourse(courseId, { skills: ['Banco de dados'] });
        expect(await send()).toEqual([]);

        await queue.runPending();
        mails.length = 0;
        await app.get(NoticeDispatcher).sendPending(at(MATCH_WAIT_MS + MINUTE));

        expect(mails).toEqual([]);
        expect(await noticesOfTeacher()).toEqual([]);
      });

      it('com good, o match refeito como bom ainda é avisado', async () => {
        const replaced = jest.replaceProperty(
          app.get(InvitationThreshold),
          'strengths',
          [ForcaMatch.FORTE, ForcaMatch.BOA],
        );
        try {
          await publishDirect(1);
          const courseId = await createCourse();
          await queue.runPending();
          ai.strengths = { 'Turma do ensaio': 'good' };
          await patchCourse(courseId, { skills: ['Banco de dados'] });
          await queue.runPending();

          expect((await send()).map((mail) => mail.subject)).toEqual([SUBJECT]);
        } finally {
          replaced.restore();
        }
      });

      it('match que não fica pronto não segura o aviso para sempre', async () => {
        await publishDirect(1);
        const courseId = await createCourse();
        await queue.runPending();
        await patchCourse(courseId, { skills: ['Banco de dados'] });

        await app.get(NoticeDispatcher).sendPending(at(49 * 60 * MINUTE));

        expect(await noticesOfTeacher()).toMatchObject([
          { sentAt: null, failedAt: expect.any(Date) as Date },
        ]);
      });

      it('indicação que deixou de valer antes do envio é descartada', async () => {
        const demandId = await publishDirect(1);
        const courseId = await createCourse();
        await queue.runPending();
        await propose(demandId, courseId);

        expect(await send()).toEqual([]);
      });
    });
  });

  describe('versão técnica', () => {
    const ORIGINAL = 'Só no celular.';
    const TECHNICAL = 'A conexão é por rede móvel.';

    async function ask(): Promise<{ demandId: number; questionId: number }> {
      const demandId = await publishDirect(1);
      const { body } = await call(
        'post',
        `/demands/${demandId}/questions`,
        teacher,
        { text: 'Há internet?' },
      );
      const [question] = (body as { questions: { id: string }[] }).questions;
      return { demandId, questionId: Number(question.id) };
    }

    const reply = (demandId: number, questionId: number, text: string) =>
      call(
        'post',
        `/org-portal/demands/${demandId}/questions/${questionId}/answer`,
        organization,
        { text },
      );

    const teacherSees = async (demandId: number) => {
      const { body } = await call('get', `/demands/${demandId}`, teacher);
      return (
        body as {
          demand: { questions: { replies: Record<string, string>[] }[] };
        }
      ).demand.questions[0].replies[0];
    };

    const technicalQueue = () => app.get(TechnicalTextQueue);
    const newTechnicalQueue = () =>
      new TechnicalTextQueue(
        db,
        app.get(TechnicalTextService),
        app.get(AiService),
        new AiQuota(),
      );

    afterEach(async () => {
      await db.technicalTextJob.deleteMany();
    });

    it('chega depois da resposta, só para o docente', async () => {
      const { demandId, questionId } = await ask();

      const answered = await reply(demandId, questionId, ORIGINAL);
      expect(await teacherSees(demandId)).not.toHaveProperty('technicalText');
      await technicalQueue().runPending();

      expect(await teacherSees(demandId)).toMatchObject({
        text: ORIGINAL,
        technicalText: TECHNICAL,
      });
      const organizationSees = [answered];
      for (const path of ['', '/questions', `/${demandId}`]) {
        organizationSees.push(
          await call('get', `/org-portal/demands${path}`, organization),
        );
      }
      expect(organizationSees.map(({ status }) => status)).toEqual([
        201, 200, 200, 200,
      ]);
      const seen = JSON.stringify(organizationSees);
      expect(seen).toContain(ORIGINAL);
      expect(seen).not.toMatch(/technicalText|rede móvel/);
    });

    it('resposta editada perde a versão antiga na hora', async () => {
      const { demandId, questionId } = await ask();
      await reply(demandId, questionId, ORIGINAL);
      await technicalQueue().runPending();

      await reply(demandId, questionId, 'Agora só no celular da sede.');

      expect(await teacherSees(demandId)).not.toHaveProperty('technicalText');
      expect(await db.technicalTextJob.count()).toBe(1);
    });

    it('a versão de uma resposta já trocada é descartada', async () => {
      const { demandId, questionId } = await ask();
      await reply(demandId, questionId, ORIGINAL);
      let release = () => {};
      let arrived = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      const reached = new Promise<void>((resolve) => (arrived = resolve));
      ai.before = async () => {
        ai.before = () => {};
        arrived();
        await released;
      };
      const translation = technicalQueue().runPending();
      await reached;

      await reply(demandId, questionId, 'Só no celular da sede.');
      await db.technicalTextJob.updateMany({
        data: { nextAttemptAt: new Date(Date.now() + MINUTE) },
      });
      release();
      await translation;

      expect(await teacherSees(demandId)).not.toHaveProperty('technicalText');
      expect(await db.technicalTextJob.count()).toBe(1);
    });

    it('dois processos traduzem cada resposta uma vez', async () => {
      const { demandId, questionId } = await ask();
      await reply(demandId, questionId, ORIGINAL);

      await Promise.all([
        newTechnicalQueue().runPending(),
        newTechnicalQueue().runPending(),
      ]);

      expect(ai.sent).toHaveLength(1);
      expect(await db.technicalTextJob.count()).toBe(0);
    });

    it.each([
      ['no sucesso', ORIGINAL],
      ['na falha', 'No celular e no MySQL.'],
    ])(
      'nome citado sai dos registros da IA %s',
      async (_name, text) => {
        const { demandId, questionId } = await ask();
        ai.people = [{ kind: 'NOME', excerpt: 'Josefa Exemplo' }];
        await reply(demandId, questionId, `${text} Josefa Exemplo cuida.`);

        await technicalQueue().runPending();

        const runs = await db.aiRun.findMany({ where: { demandId } });
        expect(runs.length).toBeGreaterThan(0);
        expect(JSON.stringify(runs)).not.toContain('Josefa');
      },
      30_000,
    );

    async function askAgain(demandId: number): Promise<number> {
      const { body } = await call(
        'post',
        `/demands/${demandId}/questions`,
        teacher,
        { text: 'Mais uma dúvida?' },
      );
      const questions = (body as { questions: { id: string }[] }).questions;
      return Math.max(...questions.map(({ id }) => Number(id)));
    }

    it('nome da organização e do ponto focal não vão à IA, e a versão devolve os nomes', async () => {
      const { demandId, questionId } = await ask();
      await reply(
        demandId,
        questionId,
        `${ORIGINAL} Fale com a ONG Segredo Vivo ou com Contato Reservado.`,
      );

      await technicalQueue().runPending();

      const [sent] = ai.sent.filter(({ step }) => step === 'translation');
      expect(sent.raw).not.toMatch(/Segredo|Reservado/);
      expect(sent.raw).toContain('[organização]');
      expect(sent.raw).toContain('[contato]');
      expect(await teacherSees(demandId)).toMatchObject({
        technicalText: `${TECHNICAL} Fale com ponto focal e ONG Segredo Vivo.`,
      });
      const runs = await db.aiRun.findMany({
        where: { demandId, kind: 'TRADUCAO' },
      });
      expect(JSON.stringify(runs)).not.toMatch(/Segredo|Reservado/);
    });

    it('nome que aparece numa segunda pergunta limpa a tentativa da primeira', async () => {
      const { demandId, questionId } = await ask();
      await reply(demandId, questionId, `${ORIGINAL} Josefa Exemplo cuida.`);
      await technicalQueue().runPending();
      expect(
        JSON.stringify(await db.aiRun.findMany({ where: { demandId } })),
      ).toContain('Josefa');

      const second = await askAgain(demandId);
      ai.people = [{ kind: 'NOME', excerpt: 'Josefa Exemplo' }];
      await reply(demandId, second, 'Só no celular. Josefa Exemplo ajuda.');
      await technicalQueue().runPending();

      expect(
        JSON.stringify(await db.aiRun.findMany({ where: { demandId } })),
      ).not.toContain('Josefa');
    });

    it('desistir sem nome apaga o texto das tentativas e mantém modelo e tokens', async () => {
      const { demandId, questionId } = await ask();
      ai.garbled = true;
      await reply(
        demandId,
        questionId,
        `${ORIGINAL} Quem cuida é o escritório.`,
      );

      for (let hour = 0; hour < 3; hour++) {
        await technicalQueue().runPending(at(hour * 60 * MINUTE));
      }

      expect(await db.technicalTextJob.count()).toBe(0);
      const runs = await db.aiRun.findMany({
        where: { demandId, kind: 'TRADUCAO' },
      });
      expect(runs.length).toBeGreaterThanOrEqual(3);
      for (const run of runs) {
        expect(run.input).toEqual({
          question: '[apagado]',
          answer: '[apagado]',
        });
        expect(run).toMatchObject({
          rawOutput: '[apagado]',
          error: '[apagado]',
          model: 'fake',
          inputTokens: 1,
        });
      }
    }, 60_000);

    it('IA fora do ar: responder funciona e o docente vê o original', async () => {
      const { demandId, questionId } = await ask();
      ai.before = () => {
        throw new AiProviderError('rejected', 'HTTP 400');
      };

      expect((await reply(demandId, questionId, ORIGINAL)).status).toBe(201);
      await technicalQueue().runPending();

      expect(await teacherSees(demandId)).toMatchObject({ text: ORIGINAL });
      expect(await db.technicalTextJob.findMany()).toMatchObject([
        { failures: 1 },
      ]);
    });
  });
});
