import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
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
import { MatchStrength } from './../src/modules/matchmaking/match.types';
import { MatchQueue } from './../src/modules/matchmaking/matchQueue.service';
import { TECHNICAL_TEXT_PROMPT } from './../src/modules/technicalText/technicalText.prompt';
import { TechnicalTextQueue } from './../src/modules/technicalText/technicalTextQueue.service';
import { TechnicalTextService } from './../src/modules/technicalText/technicalText.service';
import { TriageQueue } from './../src/modules/triage/triageQueue.service';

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
  /** Pelo nome da turma; sem entrada, `strong`. */
  strengths: Record<string, MatchStrength> = {};
  before: (step: Step, raw: string) => Promise<void> | void = () => {};

  async generate({ system, input }: AiGenerateRequest): Promise<AiGeneration> {
    const step = stepOf(system);
    this.sent.push({ step, raw: input });
    await this.before(step, input);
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
        technicalText: answer.includes('MySQL')
          ? 'A base usa rede móvel e Oracle.'
          : 'A conexão é por rede móvel.',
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

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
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
    await app.init();
    db = app.get(PrismaService);
    triageQueue = app.get(TriageQueue);
    const catalog = JSON.parse(
      readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
    ) as CatalogEntry[];
    await importCourseCatalog(db, catalog);
    await ensureCurrentSemester();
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
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  const newQueue = (service = app.get(AiService)) =>
    new MatchQueue(db, app.get(MatchService), service, new AiQuota());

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
      data: { userId, name: 'Docente do ensaio' },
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
    method: 'get' | 'post' | 'patch',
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

  async function createCourse(
    name = 'Turma do ensaio',
    change: object = {},
    as = teacher,
  ): Promise<number> {
    const { status, body } = await call('post', '/disciplines', as, {
      name,
      code: randomUUID().slice(0, 8),
      level: 'advanced',
      students: 20,
      teamSize: 5,
      skills: [SKILL],
      ...change,
    });
    expect(status).toBe(201);
    return Number((body as { id: string }).id);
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

  /** Publicada direto no banco; a mais nova é a de maior `age`. */
  async function publishDirect(age: number): Promise<number> {
    const demand = await db.demand.create({
      data: {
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
      },
    });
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

  it('levar a demanda para a turma libera a vaga da indicação', async () => {
    const ids: number[] = [];
    for (let age = 1; age <= 4; age++) ids.push(await publishDirect(age));
    const courseId = await createCourse();
    await queue.runPending();

    await db.project.create({
      data: { demandId: ids[3], courseId, title: 'Projeto do ensaio' },
    });
    await createCourse('Segunda turma');
    await queue.runPending();

    expect(await invited()).toEqual(ids.slice(0, 3));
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
