import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  PapelUsuario,
  TipoExecucaoIa,
  TipoParceiro,
  TipoRevisao,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { App } from 'supertest/types';
import { raceAgainst } from './support/raceAgainst';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { NoticeDispatcher } from './../src/modules/notices/noticeDispatcher.service';
import { Notices } from './../src/modules/notices/notices.service';
import {
  EmailSender,
  SendMailOptions,
} from './../src/modules/notifications/emailSender';
import {
  AiGenerateRequest,
  AiGeneration,
  AiProvider,
  AiProviderError,
} from './../src/modules/ai/aiProvider';
import { AiQuota } from './../src/modules/ai/aiQuota';
import { AiService } from './../src/modules/ai/ai.service';
import { DepartedRunsCleanup } from './../src/modules/ai/departedRunsCleanup.service';
import { AI_RUNTIME } from './../src/modules/ai/aiRuntime';
import { MatchQueue } from './../src/modules/matchmaking/matchQueue.service';
import {
  CatalogEntry,
  importCourseCatalog,
} from './../src/modules/courseCatalog/courseCatalog.import';
import {
  DecisionOutput,
  SearchOutput,
} from './../src/modules/triage/triage.schemas';
import {
  listFlagged,
  listWaitingTooLong,
  retryTriage,
} from './../src/modules/triage/flaggedTriage';
import { TriageService } from './../src/modules/triage/triage.service';
import { TriageQueue } from './../src/modules/triage/triageQueue.service';

// Só com o e-mail ligado a fila de avisos existe. O remetente é falso e o
// servidor não resolve: nada sai da máquina.
process.env.MAIL_ENABLED = 'true';
process.env.SMTP_HOST = 'smtp.invalid';
process.env.MAIL_FROM = 'teste@plei.invalid';
process.env.FRONTEND_URL = 'http://plei.invalid';

const COURSE = 'desenvolvimento-de-software';
const MINUTE = 60_000;

const answers = {
  description: 'Os livros emprestados somem.',
  affectedPublic: 'Leitores do bairro',
  expectedOutcome: 'Saber quem está com cada livro',
  offers: ['Um computador', 'Conversa com a equipe'],
};

const PUBLISH: DecisionOutput = {
  request: 'Controlar empréstimos',
  deciding: null,
  gap: null,
  scopeFit: 'CABE_NO_SEMESTRE',
  blockKind: null,
  decision: 'PUBLICAR',
  reason: 'O problema está claro.',
  question: null,
  title: 'Controle de empréstimos',
  headline: 'O caderno se perde.',
  courses: [
    {
      key: COURSE,
      passage: 1,
      reason: 'A turma constrói o sistema.',
      skills: ['Testes de software'],
    },
  ],
  scopeCut: null,
  risks: ['Pouco tempo das voluntárias'],
  constraints: ['Só aos sábados'],
  sensitive: true,
};

const ASK: DecisionOutput = {
  ...PUBLISH,
  decision: 'PERGUNTAR',
  question: { text: 'Há internet aí?', exampleAnswer: 'Sim, na sede.' },
};

type Step = 'search' | 'decision';
interface SentInput {
  answers: { today: string };
  clarifications: { question: string; answer: string | null }[];
}

/** Responde conforme a etapa. O teste troca `respond` para falhar ou parar. */
class ScriptedProvider extends AiProvider {
  readonly name = 'fake';
  readonly model = 'fake';
  decision: DecisionOutput = PUBLISH;
  people: SearchOutput['people'] = [];
  readonly sent: { step: Step; input: SentInput }[] = [];
  before: (step: Step) => Promise<void> | void = () => {};

  async generate({ system, input }: AiGenerateRequest): Promise<AiGeneration> {
    const step = system.includes('<catalogo>') ? 'search' : 'decision';
    this.sent.push({ step, input: JSON.parse(input) as SentInput });
    await this.before(step);
    const output =
      step === 'search'
        ? { people: this.people, need: 'Cadastro', candidates: [COURSE] }
        : this.decision;
    return {
      text: JSON.stringify(output),
      model: this.model,
      inputTokens: 1,
      outputTokens: 1,
      stopReason: 'completed',
    };
  }
}

describe('Fila da triagem (Postgres real, provedor falso)', () => {
  let app: INestApplication<App>;
  let ai: ScriptedProvider;
  let db: PrismaService;
  let queue: TriageQueue;
  /** Outro processo: fila própria, sobre o mesmo banco. */
  let otherQueue: TriageQueue;
  let token: string;
  let partnerId: number;
  let teacherToken: string;
  let teacherId: number;
  let orgEmail: string;
  let orgUserId: number;
  const sent: SendMailOptions[] = [];
  const userIds: number[] = [];
  const partnerIds: number[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(AI_RUNTIME)
      .useFactory({
        factory: () => ({
          prices: null,
          // O mesmo provedor em todos os processos, trocado a cada teste
          provider: {
            name: 'fake',
            model: 'fake',
            generate: (sent: AiGenerateRequest) => ai.generate(sent),
          },
        }),
      })
      .overrideProvider(EmailSender)
      .useValue({
        send: (mail: SendMailOptions) => Promise.resolve(void sent.push(mail)),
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
    // Cada teste decide quando a fila anda
    jest.spyOn(app.get(TriageQueue), 'wake').mockReturnValue();
    // O match tem suíte própria e não deve gastar respostas desta
    jest.spyOn(app.get(MatchQueue), 'wake').mockReturnValue();
    await app.init();
    // Os pedidos simultâneos precisam de um servidor já no ar
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
    const catalog = JSON.parse(
      readFileSync('prisma/data/courseCatalog.json', 'utf-8'),
    ) as CatalogEntry[];
    await importCourseCatalog(db, catalog);
    teacherToken = await createTeacher();
  }, 60_000);

  beforeEach(async () => {
    for (const level of ['warn', 'error', 'log'] as const) {
      jest.spyOn(Logger.prototype, level).mockReturnValue();
    }
    await db.triageJob.deleteMany();
    await db.emailNotice.deleteMany();
    sent.length = 0;
    ai = new ScriptedProvider();
    queue = newQueue();
    otherQueue = newQueue();
    ({ token, partnerId } = await createOrganization());
  });

  afterAll(async () => {
    const demand = { partnerId: { in: partnerIds } };
    await db.project.deleteMany({ where: { demand } });
    await db.course.deleteMany({ where: { professorId: teacherId } });
    await db.demand.deleteMany({ where: demand });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  const newQueue = (
    config = new ConfigService(),
    service = app.get(AiService),
  ) =>
    new TriageQueue(
      db,
      app.get(TriageService),
      service,
      app.get(Notices),
      config,
      app.get(MatchQueue),
      new AiQuota(),
    );

  async function createOrganization() {
    const email = `${randomUUID()}@ong.org`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.PARCEIRO,
        partner: {
          create: {
            name: 'ONG Segredo do Nome',
            focalName: 'Contato Reservado',
            type: TipoParceiro.EMPRESA,
            classLimit: 3,
          },
        },
      },
      include: { partner: true },
    });
    userIds.push(user.id);
    partnerIds.push(user.partner!.id);
    orgEmail = email;
    orgUserId = user.id;
    return {
      token: sign(user.id, email, Role.ORGANIZATION),
      partnerId: user.partner!.id,
    };
  }

  const sign = (userId: number, email: string, role: Role) =>
    app.get(JwtService).sign({ sub: String(userId), email, role });

  async function createTeacher(): Promise<string> {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.DOCENTE,
        professor: { create: { signupStatus: 'APROVADO', name: 'Aurora' } },
      },
      include: { professor: true },
    });
    userIds.push(user.id);
    teacherId = user.professor!.id;
    return sign(user.id, email, Role.PROFESSOR);
  }

  const call = async (
    method: 'get' | 'post',
    path: string,
    body?: object,
    as = token,
  ) => {
    const response = await request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${as}`)
      .send(body);
    return {
      status: response.status,
      body: response.body as Record<string, unknown>,
    };
  };

  async function submit(change: object = {}, id?: number): Promise<number> {
    const { status, body } = await call('post', '/org-portal/demands/submit', {
      ...(id && { id: String(id) }),
      draft: { ...answers, ...change },
      consent: true,
    });
    expect(status).toBe(201);
    expect(body.stage).toBe('in-review');
    return Number(body.id);
  }

  const answer = (id: number, text: string) =>
    call('post', `/org-portal/demands/${id}/triage-answer`, {
      answer: text,
      consent: true,
    });
  const load = (id: number) =>
    db.demand.findUniqueOrThrow({
      where: { id },
      include: {
        skills: { include: { skill: true } },
        indicatedCourses: { include: { catalogCourse: true } },
        triageAnswers: { orderBy: { id: 'asc' } },
        triageJob: true,
      },
    });
  const at = (ms: number) => () => new Date(Date.now() + ms);

  /** Para na etapa pedida até o teste liberar. */
  function pauseAt(step: Step) {
    let release = () => {};
    let arrived = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    ai.before = async (current) => {
      if (current !== step) return;
      ai.before = () => {};
      arrived();
      await released;
    };
    return { reached, release: () => release() };
  }

  it('responde na hora e publica depois, com tudo o que a triagem escreveu', async () => {
    const id = await submit();
    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.EM_TRIAGEM,
      publishedAt: null,
      triageJob: { failures: 0 },
    });
    expect(
      (await call('get', `/demands/${id}`, undefined, teacherToken)).status,
    ).toBe(404);

    await queue.runPending();

    const demand = await load(id);
    expect(demand).toMatchObject({
      stage: EtapaSubmissao.PUBLICADA,
      title: PUBLISH.title,
      problem: PUBLISH.headline,
      level: 'INICIANTE',
      scopeNote: null,
      constraints: ['sensitive-data'],
      triageJob: null,
      skills: [{ skill: { name: 'Testes de software' } }],
      indicatedCourses: [{ position: 0, catalogCourse: { key: COURSE } }],
    });
    const run = await db.aiRun.findUniqueOrThrow({
      where: { id: demand.triageRunId! },
    });
    expect(run.promptVersion).toMatch(/\/decisao$/);

    const seen = await call('get', `/demands/${id}`, undefined, teacherToken);
    expect(seen.body.demand).toMatchObject({
      skills: ['Testes de software'],
      constraints: ['sensitive-data'],
      risks: PUBLISH.risks,
      limitations: PUBLISH.constraints,
      expectedOutcome: answers.expectedOutcome,
    });
    expect(JSON.stringify(ai.sent)).not.toMatch(/Segredo|Reservado/);
  });

  it('pergunta no máximo duas vezes e depois publica com a lacuna', async () => {
    ai.decision = ASK;
    const id = await submit();
    await queue.runPending();

    const detail = await call('get', `/org-portal/demands/${id}`);
    expect(detail.body).toMatchObject({
      stage: 'needs-changes',
      submission: {
        clarifications: [],
        review: {
          kind: 'question',
          note: 'Há internet aí? Exemplo de resposta: Sim, na sede.',
        },
      },
    });

    // Primeira resposta; na segunda pergunta, prefere mudar o texto
    expect((await answer(id, 'Só no celular.')).status).toBe(201);
    ai.decision = {
      ...ASK,
      question: { text: 'Quantos livros?', exampleAnswer: 'Uns cem.' },
    };
    await queue.runPending();
    await submit({ description: 'Mudei o texto todo.' }, id);
    ai.decision = { ...PUBLISH, gap: 'Não se sabe quantos livros são.' };
    await queue.runPending();

    expect(ai.sent.at(-1)!.input.clarifications).toEqual([
      { question: 'Há internet aí?', answer: 'Só no celular.' },
      { question: 'Quantos livros?', answer: null },
    ]);
    const demand = await load(id);
    expect(demand.stage).toBe(EtapaSubmissao.PUBLICADA);
    expect(demand.risks[0]).toBe(
      'Ficou sem resposta: Não se sabe quantos livros são.',
    );
    const seen = await call('get', `/demands/${id}`, undefined, teacherToken);
    expect(seen.body.demand).toMatchObject({
      clarifications: [
        { question: 'Há internet aí?', answer: 'Só no celular.' },
      ],
    });
  });

  it('com dado pessoal, devolve e não deixa o nome em ai_runs', async () => {
    ai.people = [{ kind: 'NOME', excerpt: 'Josefa Exemplo da Silva' }];
    const id = await submit({
      description: 'Josefa Exemplo da Silva, (81) 90000-0001, perde livros.',
    });

    await queue.runPending();

    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.AJUSTE_PEDIDO,
      reviewKind: TipoRevisao.BARRADA,
    });
    const runs = await db.aiRun.findMany({ where: { demandId: id } });
    expect(runs).toHaveLength(2);
    expect(JSON.stringify(runs)).toContain('[nome removido]');
    expect(JSON.stringify(runs)).not.toMatch(/Josefa|90000/);
  });

  it('cota esgotada: segue em análise, e as outras demandas também esperam', async () => {
    ai.before = () => {
      throw new AiProviderError('rate-limit', 'HTTP 429', 5 * MINUTE);
    };
    const first = await submit();
    const second = await submit({ description: 'Outro problema.' });

    await queue.runPending();

    expect(ai.sent).toHaveLength(1);
    expect((await load(first)).triageJob).toMatchObject({ failures: 1 });
    ai.before = () => {};
    await queue.runPending(at(4 * MINUTE));
    expect(ai.sent).toHaveLength(1);
    expect(await load(second)).toMatchObject({
      stage: EtapaSubmissao.EM_TRIAGEM,
    });

    await queue.runPending(at(6 * MINUTE));
    for (const id of [first, second]) {
      expect((await load(id)).stage).toBe(EtapaSubmissao.PUBLICADA);
    }
  });

  it('provedor fora do ar: tenta sem limite, com espera que cresce até uma hora', async () => {
    ai.before = () => {
      throw new AiProviderError('rejected', 'HTTP 400');
    };
    const id = await submit();
    const waits: number[] = [];
    let now = Date.now();
    for (let round = 0; round < 9; round++) {
      await queue.runPending(() => new Date(now));
      const next = (await load(id)).triageJob!.nextAttemptAt.getTime();
      waits.push(Math.round((next - now) / MINUTE));
      now = next;
    }

    expect(waits).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]);
    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.EM_TRIAGEM,
      reviewNote: null,
      triageJob: { flaggedAt: null, failures: 9 },
    });
  });

  it('três respostas sem uso: fica em análise, marcada para o L.E.I., sem barrar', async () => {
    ai.decision = { ...PUBLISH, courses: [] };
    const id = await submit();

    await queue.runPending();
    await queue.runPending(at(5 * MINUTE));
    expect((await load(id)).triageJob).toMatchObject({ invalidOutputs: 1 });
    await queue.runPending(at(15 * MINUTE));
    await queue.runPending(at(60 * MINUTE));

    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.EM_TRIAGEM,
      reviewNote: null,
      triageJob: { invalidOutputs: 3, flaggedAt: expect.any(Date) as Date },
    });
    const calls = ai.sent.length;
    await queue.runPending(at(48 * 60 * MINUTE));
    expect(ai.sent).toHaveLength(calls);

    // A organização não destrava; o L.E.I. devolve à fila
    expect(
      (
        await call('post', '/org-portal/demands/submit', {
          id: String(id),
          draft: answers,
          consent: true,
        })
      ).status,
    ).toBe(400);
    expect(await listFlagged(db)).toMatchObject([{ demandId: id }]);
    expect(await retryTriage(db, id)).toBe(true);
    expect((await load(id)).triageJob).toMatchObject({
      flaggedAt: null,
      failures: 0,
      invalidOutputs: 0,
    });
    expect(await retryTriage(db, id)).toBe(false);
    ai.decision = PUBLISH;
    await queue.runPending();
    expect((await load(id)).stage).toBe(EtapaSubmissao.PUBLICADA);
  }, 60_000);

  describe('textos de quem saiu, ao subir a API', () => {
    const run = (
      demandId: number,
      text: string,
      kind: TipoExecucaoIa = 'TRIAGEM',
      professor?: number,
    ) =>
      db.aiRun.create({
        data: {
          demandId,
          professorId: professor,
          kind,
          status: 'OK',
          provider: 'fake',
          model: 'fake',
          promptVersion: 'teste',
          input: { today: text },
          output: { decision: 'PUBLICAR' },
          rawOutput: text,
          latencyMs: 1,
          attempt: 1,
        },
        select: { id: true },
      });
    const runOf = (id: number) =>
      db.aiRun.findUniqueOrThrow({
        where: { id },
        select: { input: true, output: true, rawOutput: true, error: true },
      });
    const restart = () => app.get(DepartedRunsCleanup).onModuleInit();
    const xmin = async (id: number) =>
      (
        await db.$queryRaw<{ xmin: string }[]>`
          SELECT xmin::text AS xmin FROM ai_runs WHERE id = ${id}`
      )[0].xmin;

    it('apaga só o texto de quem saiu, e não reescreve o que já está apagado', async () => {
      const departed = await db.partner.create({
        data: {
          name: 'ONG que saiu',
          type: TipoParceiro.EMPRESA,
          accountDeletedAt: new Date(),
        },
      });
      partnerIds.push(departed.id);
      const { partnerId: live } = await createOrganization();
      const preRegistered = await db.partner.create({
        data: { name: 'Pré-cadastrada', type: TipoParceiro.EMPRESA },
      });
      partnerIds.push(preRegistered.id);
      const demandOf = (partnerId: number) =>
        db.demand.create({
          data: {
            partnerId,
            title: 'Fila',
            problem: 'p',
            description: 'd',
            affectedAudience: 'a',
            stage: EtapaSubmissao.EM_TRIAGEM,
          },
          select: { id: true },
        });
      const gone = await run(
        (await demandOf(departed.id)).id,
        'texto que saiu',
      );
      const kept = await run((await demandOf(live)).id, 'texto de conta ativa');
      const never = await run(
        (await demandOf(preRegistered.id)).id,
        'texto de pré-cadastrada',
      );
      const otherKinds = await Promise.all(
        (['MATCH', 'TRADUCAO'] as const).map(async (kind) =>
          run((await demandOf(departed.id)).id, 'texto que saiu', kind),
        ),
      );

      await restart();

      expect(await runOf(gone.id)).toEqual({
        input: {},
        output: null,
        rawOutput: null,
        error: null,
      });
      for (const { id } of otherKinds) {
        expect(await runOf(id)).toMatchObject({ input: {}, rawOutput: null });
      }
      expect(await runOf(kept.id)).toMatchObject({
        input: { today: 'texto de conta ativa' },
      });
      expect(await runOf(never.id)).toMatchObject({
        input: { today: 'texto de pré-cadastrada' },
      });

      const before = await xmin(gone.id);
      await restart();
      expect(await xmin(gone.id)).toBe(before);
    });

    it('apaga o que é de docente que saiu, com o cadastro anonimizado ou apagado', async () => {
      const teacher = async (email: string) => {
        const user = await db.user.create({
          data: {
            email,
            passwordHash: '',
            role: PapelUsuario.DOCENTE,
            professor: {
              create: { signupStatus: 'APROVADO', name: 'Docente' },
            },
          },
          select: { id: true, professor: { select: { id: true } } },
        });
        userIds.push(user.id);
        return { userId: user.id, id: user.professor!.id };
      };
      const active = await teacher(`${randomUUID()}@plei.invalid`);
      const anonymized = await teacher(`${randomUUID()}@deleted.local`);
      const erased = await teacher(`${randomUUID()}@plei.invalid`);
      await db.user.delete({ where: { id: erased.userId } });

      const { partnerId: live } = await createOrganization();
      const demandAskedBy = async (...teachers: number[]) => {
        const demand = await db.demand.create({
          data: {
            partnerId: live,
            title: 'Fila',
            problem: 'p',
            description: 'd',
            affectedAudience: 'a',
            questions: {
              create: teachers.map((id) => ({
                teacherId: id,
                text: 'Há rede?',
              })),
            },
          },
          select: { id: true },
        });
        return demand.id;
      };
      const demandId = await demandAskedBy();
      const match = (professor: number) =>
        run(demandId, 'turmas enviadas', 'MATCH', professor);
      const ofActive = await match(active.id);
      const ofAnonymized = await match(anonymized.id);
      const ofErased = await match(erased.id);
      const translation = async (...teachers: number[]) =>
        run(await demandAskedBy(...teachers), 'pergunta dele', 'TRADUCAO');
      const onlyDeparted = await translation(anonymized.id);
      const shared = await translation(anonymized.id, active.id);

      await restart();

      for (const { id } of [ofAnonymized, ofErased, onlyDeparted]) {
        expect(await runOf(id)).toMatchObject({ input: {}, rawOutput: null });
      }
      expect((await runOf(ofActive.id)).rawOutput).toBe('turmas enviadas');
      expect((await runOf(shared.id)).rawOutput).toBe('pergunta dele');
    });
  });

  describe('esperando demais na triagem', () => {
    const HOUR = 3_600_000;
    const demandData = (partnerId: number) => ({
      partnerId,
      title: 'Fila',
      problem: 'p',
      description: 'd',
      affectedAudience: 'a',
    });

    it('lista por falhas ou por envio antigo, sem texto, e tenta de novo', async () => {
      const now = new Date();
      const { id: old } = await db.demand.create({
        data: {
          ...demandData(partnerId),
          stage: EtapaSubmissao.EM_TRIAGEM,
          submittedAt: new Date(now.getTime() - 7 * HOUR),
        },
      });
      const { id: failing } = await db.demand.create({
        data: {
          ...demandData(partnerId),
          stage: EtapaSubmissao.EM_TRIAGEM,
          submittedAt: new Date(now.getTime() - HOUR),
        },
      });
      const { id: fresh } = await db.demand.create({
        data: {
          ...demandData(partnerId),
          stage: EtapaSubmissao.EM_TRIAGEM,
          submittedAt: new Date(now.getTime() - HOUR),
        },
      });
      const { id: stopped } = await db.demand.create({
        data: {
          ...demandData(partnerId),
          stage: EtapaSubmissao.EM_TRIAGEM,
          submittedAt: new Date(now.getTime() - 7 * HOUR),
        },
      });
      await db.triageJob.create({
        data: { demandId: stopped, flaggedAt: now },
      });
      await db.triageJob.create({ data: { demandId: old } });
      await db.triageJob.create({
        data: { demandId: failing, failures: 5 },
      });
      await db.triageJob.create({ data: { demandId: fresh, failures: 4 } });
      await db.aiRun.create({
        data: {
          demandId: old,
          kind: 'TRIAGEM',
          status: 'ERRO_PROVEDOR',
          provider: 'fake',
          model: 'fake',
          promptVersion: 'teste',
          input: { today: 'texto secreto' },
          latencyMs: 1,
          attempt: 1,
        },
      });

      expect(await listWaitingTooLong(db, now)).toEqual([
        {
          demandId: old,
          submittedAt: new Date(now.getTime() - 7 * HOUR),
          failures: 0,
          lastRunStatus: 'ERRO_PROVEDOR',
        },
        {
          demandId: failing,
          submittedAt: new Date(now.getTime() - HOUR),
          failures: 5,
          lastRunStatus: null,
        },
      ]);

      expect(await retryTriage(db, fresh, now)).toBe(false);
      expect(await retryTriage(db, failing, now)).toBe(true);
      expect(
        await db.triageJob.findUniqueOrThrow({
          where: { demandId: failing },
        }),
      ).toMatchObject({
        failures: 0,
        flaggedAt: null,
        nextAttemptAt: now,
      });
      expect(await listWaitingTooLong(db, now)).toHaveLength(1);
    });
  });

  describe('sem AI_PROVIDER', () => {
    const queueIn = (env: string) =>
      newQueue(
        new ConfigService({ APP_ENV: env }),
        new AiService(db, { provider: null, prices: null }),
      );

    it('em produção, espera em análise e avisa uma vez só no log', async () => {
      const id = await submit();
      const before = await load(id);
      const error = jest.spyOn(Logger.prototype, 'error');
      error.mockClear();
      const waiting = queueIn('production');

      for (let hour = 0; hour < 5; hour++) {
        await waiting.runPending(at(hour * 60 * MINUTE));
      }

      expect(await load(id)).toEqual(before);
      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('AI_PROVIDER'),
      );
    });

    it('fora dela, publica com o título tirado do texto', async () => {
      const id = await submit();

      await queueIn('development').runPending();

      expect(await load(id)).toMatchObject({
        stage: EtapaSubmissao.PUBLICADA,
        title: answers.description,
        skills: [],
      });
    });
  });

  it('dois processos na mesma fila não repetem nem esquecem demanda', async () => {
    const ids: number[] = [];
    for (let n = 0; n < 8; n++) {
      ids.push(await submit({ description: `Problema número ${n}.` }));
    }
    // Obriga os dois a trabalharem ao mesmo tempo
    let waiting = 0;
    let bothArrived = () => {};
    const both = new Promise<void>((resolve) => (bothArrived = resolve));
    ai.before = () => {
      if (++waiting === 2) bothArrived();
      return both;
    };

    await Promise.all([queue.runPending(), otherQueue.runPending()]);

    const searched = ai.sent
      .filter(({ step }) => step === 'search')
      .map(({ input }) => input.answers.today);
    expect(searched).toHaveLength(ids.length);
    expect(new Set(searched).size).toBe(ids.length);
    for (const id of ids) {
      expect((await load(id)).stage).toBe(EtapaSubmissao.PUBLICADA);
    }
  });

  it('a demanda de um processo que morreu volta quando a reserva vence', async () => {
    const id = await submit();
    const { reached, release } = pauseAt('search');
    const dead = queue.runPending();
    await reached;

    await otherQueue.runPending();
    expect(ai.sent).toHaveLength(1);
    await otherQueue.runPending(at(3 * MINUTE));
    expect((await load(id)).stage).toBe(EtapaSubmissao.PUBLICADA);

    // O primeiro não tinha morrido: o resultado atrasado não grava nada
    const { publishedAt } = await load(id);
    release();
    await dead;
    expect((await load(id)).publishedAt).toEqual(publishedAt);
  });

  it('retirada e reenviada durante a análise: só vale o envio novo', async () => {
    const id = await submit();
    const { reached, release } = pauseAt('decision');
    const analysis = queue.runPending();
    await reached;

    await db.demand.update({
      where: { id },
      data: { stage: EtapaSubmissao.RASCUNHO },
    });
    await submit({ description: 'Texto novo.' }, id);
    ai.decision = { ...PUBLISH, title: 'Do envio novo' };
    await otherQueue.runPending();
    const published = await load(id);
    ai.decision = { ...PUBLISH, title: 'Do envio velho' };
    release();
    await analysis;

    expect(published.title).toBe('Do envio novo');
    expect(await load(id)).toEqual(published);
    expect(ai.sent.at(-1)!.input.answers.today).toBe('Texto novo.');
  });

  it('o resultado do envio velho não encosta no novo que ainda espera', async () => {
    const id = await submit();
    const { reached, release } = pauseAt('decision');
    const analysis = queue.runPending();
    await reached;
    await db.demand.update({
      where: { id },
      data: { stage: EtapaSubmissao.RASCUNHO },
    });
    await submit({ description: 'Texto novo.' }, id);
    ai.before = () => {
      throw new AiProviderError('rate-limit', 'HTTP 429', MINUTE);
    };

    release();
    await analysis;

    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.EM_TRIAGEM,
      description: 'Texto novo.',
      triageJob: { failures: 1 },
    });
  });

  it('demanda apagada no meio não derruba a fila', async () => {
    const gone = await submit();
    const { reached, release } = pauseAt('decision');
    const analysis = queue.runPending();
    await reached;
    await db.demand.delete({ where: { id: gone } });
    const next = await submit({ description: 'Outro problema.' });
    release();
    await analysis;

    expect((await load(next)).stage).toBe(EtapaSubmissao.PUBLICADA);
  });

  it('resposta com nome ou CPF chega ao docente já mascarada', async () => {
    ai.decision = ASK;
    const id = await submit();
    await queue.runPending();
    expect(
      (await answer(id, 'Josefa Exemplo da Silva, CPF 11144477735.')).status,
    ).toBe(201);

    ai.people = [{ kind: 'NOME', excerpt: 'Josefa Exemplo da Silva' }];
    ai.decision = PUBLISH;
    await queue.runPending();

    const seen = await call('get', `/demands/${id}`, undefined, teacherToken);
    expect(seen.body.demand).toMatchObject({
      clarifications: [
        {
          question: 'Há internet aí?',
          answer: '[nome removido], CPF [documento removido].',
        },
      ],
    });
    expect(JSON.stringify(seen.body)).not.toMatch(/Josefa|11144477735/);
  });

  it('demanda que saiu da triagem: a fila tira o job e não chama a IA', async () => {
    const id = await submit();
    await db.demand.update({
      where: { id },
      data: { stage: EtapaSubmissao.RASCUNHO },
    });

    await queue.runPending();

    expect(ai.sent).toEqual([]);
    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.RASCUNHO,
      triageJob: null,
    });
  });

  it('a gravação do resultado espera a linha da demanda, sem escrever por cima', async () => {
    const id = await submit();
    const { reached, release } = pauseAt('decision');
    const analysis = queue.runPending();
    await reached;

    let locked = () => {};
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    let commit = () => {};
    const committing = new Promise<void>((resolve) => (commit = resolve));
    const withdrawal = db.$transaction(
      async (tx) => {
        await tx.demand.update({
          where: { id },
          data: { stage: EtapaSubmissao.RASCUNHO },
        });
        locked();
        await committing;
      },
      { timeout: 15_000 },
    );
    await lockTaken;
    release();
    await waitForLockWait('demands');
    commit();
    await withdrawal;
    await analysis;

    expect(await load(id)).toMatchObject({
      stage: EtapaSubmissao.RASCUNHO,
      publishedAt: null,
      triageJob: null,
    });
  });

  describe('organização que exclui a conta', () => {
    const leave = async () => {
      const { status } = await call('post', '/org-portal/account/delete', {
        typedEmail: orgEmail,
      });
      return status;
    };
    const runsOf = (ids: number[]) =>
      db.aiRun.findMany({ where: { demandId: { in: ids } } });
    const menu = async () => {
      const { body } = await call('get', '/demands/menu', {}, teacherToken);
      return (body as unknown as { id: string }[]).map(({ id }) => Number(id));
    };

    /** Nada do que foi escrito sobrevive, nem o que entrou depois. */
    async function expectErased(ids: number[]) {
      const runs = await runsOf(ids);
      expect(runs.length).toBeGreaterThan(0);
      for (const run of runs) {
        expect(run).toMatchObject({
          input: {},
          output: null,
          rawOutput: null,
          error: null,
        });
      }
      for (const id of ids) {
        expect(await load(id)).toMatchObject({
          stage: EtapaSubmissao.RASCUNHO,
          reviewNote: null,
          triageJob: null,
          triageAnswers: [],
        });
      }
    }

    it.each(['search', 'decision'] as const)(
      'com demanda em análise (%s), pergunta em aberto e job à espera',
      async (step) => {
        ai.decision = ASK;
        const asked = await submit({ description: 'Com pergunta aberta.' });
        await queue.runPending();
        ai.decision = PUBLISH;
        const analyzed = await submit({ description: 'Em análise.' });
        const { reached, release } = pauseAt(step);
        const analysis = queue.runPending();
        await reached;
        const waiting = await submit({ description: 'Na fila.' });

        expect(await leave()).toBe(204);
        // Os jobs saem na própria exclusão, sem esperar a fila
        expect(await db.triageJob.count()).toBe(0);
        release();
        await analysis;
        const calls = ai.sent.length;
        await queue.runPending(at(60 * MINUTE));

        expect(ai.sent).toHaveLength(calls);
        await expectErased([asked, analyzed]);
        expect(await load(waiting)).toMatchObject({
          stage: EtapaSubmissao.RASCUNHO,
          triageJob: null,
        });
        expect((await load(analyzed)).publishedAt).toBeNull();
        const published = await menu();
        for (const id of [asked, analyzed, waiting]) {
          expect(published).not.toContain(id);
        }
      },
    );

    it('a análise que falha depois da exclusão também não deixa texto', async () => {
      const id = await submit();
      const { reached, release } = pauseAt('decision');
      const analysis = queue.runPending();
      await reached;

      expect(await leave()).toBe(204);
      ai.decision = { ...PUBLISH, courses: [] };
      release();
      await analysis;

      await expectErased([id]);
    });

    it('com turma aceita, a pergunta que o docente leu fica', async () => {
      ai.decision = ASK;
      const id = await submit();
      await queue.runPending();
      await answer(id, 'Só no celular.');
      ai.decision = PUBLISH;
      await queue.runPending();
      const course = await db.course.create({
        data: {
          professorId: teacherId,
          name: 'Turma',
          code: randomUUID(),
          semester: '2026.2',
          enrolledStudents: 30,
        },
      });
      await db.project.create({
        data: {
          demandId: id,
          courseId: course.id,
          title: 'Projeto',
          stage: EstagioProjeto.EM_NEGOCIACAO,
        },
      });

      expect(await leave()).toBe(204);

      expect(await load(id)).toMatchObject({
        stage: EtapaSubmissao.PUBLICADA,
        triageAnswers: [{ answer: 'Só no celular.' }],
      });
      for (const run of await runsOf([id])) {
        expect(run.input).toEqual({});
      }
    });

    describe.each([
      ['partners', 'SELECT id FROM partners WHERE id = $1 FOR UPDATE'],
      // NO KEY UPDATE deixa passar o registro da chamada, que aponta para a demanda
      ['demands', 'SELECT id FROM demands WHERE id = $1 FOR NO KEY UPDATE'],
    ])('ao mesmo tempo que a publicação, disputando %s', (table, lock) => {
      it.each(['exclusão', 'publicação'])(
        'com a %s na frente, termina sem impasse e fora do cardápio',
        async (first) => {
          const id = await submit();
          const { reached, release } = pauseAt('decision');
          const analysis = queue.runPending();
          await reached;
          // A análise segue só quando a disputa começa
          const publish = () => {
            release();
            return analysis;
          };
          const errors = jest.spyOn(Logger.prototype, 'error');
          errors.mockClear();

          const results = await raceAgainst<unknown>(
            lock,
            [table === 'partners' ? partnerId : id],
            first === 'exclusão' ? [leave, publish] : [publish, leave],
          );

          expect(results).toContain(204);
          expect(errors).not.toHaveBeenCalled();
          const demand = await load(id);
          expect(demand).toMatchObject({
            stage: EtapaSubmissao.RASCUNHO,
            triageJob: null,
          });
          expect(demand.publishedAt === null).toBe(first === 'exclusão');
          expect(await menu()).not.toContain(id);
          await expectErased([id]);
          expect(await queued()).toEqual([]);
          await sendNotices();
          expect(sent).toEqual([]);
        },
      );
    });

    it.each([
      ['guardar rascunho', 'draft'],
      ['enviar', 'submit'],
      ['responder à triagem', 'answer'],
      ['excluir o rascunho', 'delete'],
    ])('%s durante a exclusão não grava nem enfileira', async (_, action) => {
      ai.decision = ASK;
      const asked = await submit();
      await queue.runPending();
      const draft = await db.demand.create({
        data: {
          partnerId,
          title: '',
          problem: '',
          description: 'Rascunho.',
          affectedAudience: '',
          stage: EtapaSubmissao.RASCUNHO,
        },
      });
      const writes = {
        draft: () => call('post', '/org-portal/demands/draft', { draft: {} }),
        submit: () =>
          call('post', '/org-portal/demands/submit', {
            draft: { ...answers, description: 'Outra.' },
            consent: true,
          }),
        answer: () => answer(asked, 'Trinta.'),
        delete: async () => {
          const response = await request(app.getHttpServer())
            .delete(`/org-portal/demands/draft/${draft.id}`)
            .set('Authorization', `Bearer ${token}`);
          return { status: response.status };
        },
      };

      const [deletion, write] = await raceAgainst<unknown>(
        'SELECT id FROM partners WHERE id = $1 FOR UPDATE',
        [partnerId],
        [leave, writes[action as keyof typeof writes]],
      );

      expect(deletion).toBe(204);
      expect(write).toMatchObject({ status: 404 });
      expect(await db.demand.count({ where: { partnerId } })).toBe(2);
      expect(await db.triageJob.count()).toBe(0);
    });
  });

  describe('avisos à organização', () => {
    const BAR: DecisionOutput = {
      ...PUBLISH,
      decision: 'BARRAR',
      blockKind: 'OFENSIVO',
      reason: 'O pedido ofende pessoas.',
    };
    const OUTCOMES = [
      ['pergunta', ASK, 'triage_question', 'triageQuestion'],
      ['publicação', PUBLISH, 'demand_published', 'demandPublished'],
      ['devolução', BAR, 'demand_returned', 'demandReturned'],
    ] as const;
    const move = (id: number, stage: EtapaSubmissao) =>
      db.demand.update({ where: { id }, data: { stage } });

    async function decide(decision: DecisionOutput, change: object = {}) {
      ai.decision = decision;
      const id = await submit(change);
      await queue.runPending();
      return id;
    }

    it.each(OUTCOMES)(
      'a %s gera um aviso, com o link da demanda e sem texto no assunto',
      async (_, decision, kind) => {
        const id = await decide(decision);

        expect(await queued()).toEqual([kind]);
        await sendNotices();

        expect(sent).toHaveLength(1);
        const [{ to, subject, html, text }] = sent;
        expect(to).toBe(orgEmail);
        expect(text).toContain(
          `http://plei.invalid/organizacao/demandas/${id}`,
        );
        expect(subject).not.toContain(PUBLISH.title);
        expect(subject).not.toContain(answers.description);
        expect(`${subject}${html}${text}`).not.toMatch(/[—–]|ofende/);
        if (kind === 'demand_returned') {
          expect(`${html}${text}`).not.toContain(answers.description);
        }
      },
    );

    it.each(OUTCOMES)(
      'a %s de um resultado descartado não avisa ninguém',
      async (_, decision) => {
        ai.decision = decision;
        const id = await submit();
        const { reached, release } = pauseAt('decision');
        const analysis = queue.runPending();
        await reached;
        await move(id, EtapaSubmissao.RASCUNHO);
        release();
        await analysis;

        expect(await queued()).toEqual([]);
      },
    );

    it.each(OUTCOMES)(
      'a %s desfeita não deixa aviso, e a nova tentativa avisa uma vez',
      async (_, decision, kind, method) => {
        const notices = app.get(Notices);
        const real = notices[method].bind(notices);
        const failing = jest
          .spyOn(notices, method)
          .mockImplementationOnce(async (tx, id) => {
            await real(tx, id);
            throw new Error('caiu antes de confirmar');
          });

        const id = await decide(decision);

        expect(failing).toHaveBeenCalledTimes(1);
        expect(await queued()).toEqual([]);
        expect(await load(id)).toMatchObject({
          stage: EtapaSubmissao.EM_TRIAGEM,
          triageAnswers: [],
        });

        await queue.runPending(at(5 * MINUTE));
        expect(await queued()).toEqual([kind]);
        failing.mockRestore();
      },
    );

    it.each(OUTCOMES)(
      'o aviso de %s some se a organização saiu antes do envio',
      async (_, decision) => {
        await decide(decision);
        // Sem apagar o usuário, que levaria os avisos junto
        await db.partner.update({
          where: { id: partnerId },
          data: { accountDeletedAt: new Date() },
        });

        await sendNotices();

        expect(sent).toEqual([]);
        expect(await queued()).toEqual([]);
      },
    );

    it.each(['respondida', 'trocada por um envio sem resposta'])(
      'pergunta %s antes do envio não vai por e-mail',
      async (how) => {
        const id = await decide(ASK);
        if (how === 'respondida') {
          await answer(id, 'Só no celular.');
        } else {
          await submit({ description: 'Mudei o texto.' }, id);
        }

        await sendNotices();

        expect(sent).toEqual([]);
        expect(await queued()).toEqual([]);
      },
    );

    it('a pergunta seguinte gera aviso novo, e só ela é enviada', async () => {
      const id = await decide(ASK);
      await answer(id, 'Só no celular.');
      ai.decision = {
        ...ASK,
        question: { text: 'Quantos livros?', exampleAnswer: 'Uns cem.' },
      };
      await queue.runPending();

      expect(await queued()).toEqual(['triage_question', 'triage_question']);
      await sendNotices();
      expect(sent).toHaveLength(1);
    });

    it('devolvida duas vezes avisa duas, e só a última é enviada', async () => {
      const id = await decide(BAR);
      await submit({ description: 'Segunda versão.' }, id);
      await queue.runPending();

      expect(await queued()).toEqual(['demand_returned', 'demand_returned']);
      await sendNotices();
      expect(sent).toHaveLength(1);
    });

    it('reenviada e publicada de novo gera aviso novo', async () => {
      const id = await decide(PUBLISH);
      await sendNotices();
      await move(id, EtapaSubmissao.RASCUNHO);
      await submit({}, id);
      await queue.runPending();

      expect(await queued()).toEqual(['demand_published', 'demand_published']);
      await sendNotices();
      expect(sent).toHaveLength(2);
    });

    it('publicação que saiu do cardápio antes do envio não vai', async () => {
      await db.partner.update({
        where: { id: partnerId },
        data: { classLimit: 1 },
      });
      const first = await decide(PUBLISH);
      const course = await db.course.create({
        data: {
          professorId: teacherId,
          name: 'Turma',
          code: randomUUID(),
          semester: '2026.2',
          enrolledStudents: 30,
        },
      });
      await db.project.create({
        data: {
          demandId: first,
          courseId: course.id,
          title: 'Projeto',
          stage: EstagioProjeto.EM_NEGOCIACAO,
        },
      });

      await sendNotices();

      expect(sent).toEqual([]);
      expect(await queued()).toEqual([]);
    });

    it('publicada sem IA, fora de produção, também avisa', async () => {
      await submit();
      await newQueue(
        new ConfigService({ APP_ENV: 'development' }),
        new AiService(db, { provider: null, prices: null }),
      ).runPending();

      expect(await queued()).toEqual(['demand_published']);
    });
  });

  describe('envio que saiu da análise', () => {
    const steps = () => ai.sent.map(({ step }) => step);

    it.each(['retirado', 'reenviado'])(
      '%s durante a busca: a segunda chamada não acontece',
      async (how) => {
        const id = await submit();
        const { reached, release } = pauseAt('search');
        const analysis = queue.runPending();
        await reached;
        await db.demand.update({
          where: { id },
          data: { stage: EtapaSubmissao.RASCUNHO },
        });
        if (how === 'reenviado') await submit({ description: 'Novo.' }, id);
        release();
        await analysis;

        const old = ai.sent.filter(
          ({ input }) => input.answers.today === answers.description,
        );
        expect(old.map(({ step }) => step)).toEqual(['search']);
        expect(steps()).toEqual(
          how === 'retirado' ? ['search'] : ['search', 'search', 'decision'],
        );
        expect(await queued()).toEqual(
          how === 'retirado' ? [] : ['demand_published'],
        );
        expect(await db.triageJob.count()).toBe(0);
      },
    );

    it('com a conta excluída durante a busca, nada mais vai à IA', async () => {
      await submit();
      const { reached, release } = pauseAt('search');
      const analysis = queue.runPending();
      await reached;
      await call('post', '/org-portal/account/delete', {
        typedEmail: orgEmail,
      });
      release();
      await analysis;

      expect(steps()).toEqual(['search']);
    });

    it('não repete a decisão que veio inválida', async () => {
      ai.decision = { ...PUBLISH, courses: [] };
      const id = await submit();
      const { reached, release } = pauseAt('decision');
      const analysis = queue.runPending();
      await reached;
      await db.demand.update({
        where: { id },
        data: { stage: EtapaSubmissao.RASCUNHO },
      });
      release();
      await analysis;

      expect(steps()).toEqual(['search', 'decision']);
    });
  });

  it.each([
    ['desiste', 0],
    ['encerra o projeto', 1],
  ])(
    'organização que saiu: quando a última turma %s, ficam %i respostas',
    async (how, kept) => {
      ai.decision = ASK;
      const id = await submit();
      await queue.runPending();
      await answer(id, 'Só no celular.');
      ai.decision = PUBLISH;
      await queue.runPending();
      const course = await db.course.create({
        data: {
          professorId: teacherId,
          name: 'Turma',
          code: randomUUID(),
          semester: '2026.2',
          enrolledStudents: 30,
        },
      });
      const closing = how !== 'desiste';
      const project = await db.project.create({
        data: {
          demandId: id,
          courseId: course.id,
          title: 'Projeto',
          stage: closing
            ? EstagioProjeto.REGISTRADA
            : EstagioProjeto.EM_NEGOCIACAO,
          milestones: {
            // Só falta encerrar: as etapas são concluídas em ordem
            create: Object.values(EtapaProjeto).map((step) => ({
              step,
              dueAt: new Date(),
              doneAt: step === EtapaProjeto.ENCERRAMENTO ? null : new Date(),
            })),
          },
        },
      });
      await call('post', '/org-portal/account/delete', {
        typedEmail: orgEmail,
      });
      expect((await load(id)).triageAnswers).toHaveLength(1);

      if (closing) {
        const response = await request(app.getHttpServer())
          .patch(`/projects/${project.id}/milestones/closing`)
          .set('Authorization', `Bearer ${teacherToken}`)
          .send({ outcome: { summary: 'Entregue.', adoption: 'in_use' } });
        expect(response.status).toBe(200);
      } else {
        const response = await request(app.getHttpServer())
          .delete(`/projects/${project.id}/withdraw`)
          .set('Authorization', `Bearer ${teacherToken}`);
        expect(response.status).toBe(204);
      }

      const demand = await load(id);
      expect(demand.stage).toBe(EtapaSubmissao.RASCUNHO);
      expect(demand.triageAnswers).toHaveLength(kept);
    },
  );

  const queued = async () =>
    (
      await db.emailNotice.findMany({
        where: { userId: orgUserId },
        orderBy: { id: 'asc' },
      })
    ).map(({ kind }) => kind);

  const sendNotices = () => app.get(NoticeDispatcher).sendPending();

  it('pede a organização antes da demanda, a ordem da exclusão de conta', async () => {
    const id = await submit();
    const { reached, release } = pauseAt('decision');
    const analysis = queue.runPending();
    await reached;

    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM partners WHERE id = ${partnerId} FOR UPDATE`;
      release();
      await waitForLockWait('partners');
      // Quem exclui a conta ainda precisa conseguir a demanda, e nada foi gravado
      await tx.$queryRaw`SELECT id FROM demands WHERE id = ${id} FOR UPDATE NOWAIT`;
      expect((await load(id)).stage).toBe(EtapaSubmissao.EM_TRIAGEM);
    });
    await analysis;

    expect((await load(id)).stage).toBe(EtapaSubmissao.PUBLICADA);
  });

  it('a escrita da organização também a trava antes da demanda', async () => {
    const draft = await db.demand.create({
      data: {
        partnerId,
        title: '',
        problem: '',
        description: 'Rascunho.',
        affectedAudience: '',
        stage: EtapaSubmissao.RASCUNHO,
      },
    });
    let sent: Promise<number> | undefined;

    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM partners WHERE id = ${partnerId} FOR UPDATE`;
      sent = submit({}, draft.id);
      await waitForLockWait('partners');
      await tx.$queryRaw`SELECT id FROM demands WHERE id = ${draft.id} FOR UPDATE NOWAIT`;
    });

    expect(await sent).toBe(draft.id);
  });

  it('publica sem furar o limite de turmas da organização', async () => {
    await db.partner.update({
      where: { id: partnerId },
      data: { classLimit: 1 },
    });
    const taken = await db.demand.create({
      data: {
        partnerId,
        title: 'Ocupada',
        problem: 'p',
        description: 'd',
        affectedAudience: 'a',
        stage: EtapaSubmissao.PUBLICADA,
      },
    });
    const course = await db.course.create({
      data: {
        professorId: teacherId,
        name: 'Turma',
        code: randomUUID(),
        semester: '2026.2',
        enrolledStudents: 30,
      },
    });
    await db.project.create({
      data: {
        demandId: taken.id,
        courseId: course.id,
        title: 'Projeto',
        stage: EstagioProjeto.EM_NEGOCIACAO,
      },
    });
    const id = await submit();

    await queue.runPending();

    expect((await load(id)).stage).toBe(EtapaSubmissao.PUBLICADA);
    const { body } = await call('get', '/demands/menu', {}, teacherToken);
    expect(JSON.stringify(body)).not.toContain(`"id":"${id}"`);
    const seen = await call('get', `/demands/${id}`, undefined, teacherToken);
    expect(seen.body.demand).toMatchObject({ status: 'full' });
  });

  /** Espera até uma sessão ficar presa num bloqueio sobre a tabela. */
  async function waitForLockWait(table: string) {
    for (let tries = 0; tries < 400; tries++) {
      const [{ waiting }] = await db.$queryRaw<{ waiting: bigint }[]>`
        SELECT count(*) AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE ${`%${table}%`}`;
      if (Number(waiting) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`nenhuma sessão esperou o bloqueio de ${table}`);
  }
});
