import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PapelUsuario, SituacaoCadastro, TipoParceiro } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { EmailSender } from './../src/modules/notifications/emailSender';
import { TERMS_VERSION } from './../src/modules/terms/terms';

const PREFIX = `cad${randomUUID().slice(0, 8)}`;
const SEMESTER = `e2e-${randomUUID()}`;
const PASSWORD = 'senhaSegura123';
const NOT_VALIDATED = 'Seu cadastro ainda não foi validado.';
const UNKNOWN_COURSE =
  'Uma das cadeiras escolhidas não está mais no catálogo. Escolha de novo.';
const NO_COURSE = 'Escolha pelo menos uma cadeira.';
const NO_TEACHER_WITH_EMAIL =
  'Nenhum docente cadastrado com este e-mail. Peça ao colega que crie a conta na plataforma antes de convidá-lo.';

const EXTRA_PREFIX = `${PREFIX}-x`;
const BANCO = `${PREFIX}-banco`;
const COMPILADORES = `${PREFIX}-compiladores`;
const REDES = `${PREFIX}-redes`;

interface Signup {
  email: string;
  token: string;
  userId: number;
  professorId: number;
}

interface CourseOption {
  key: string;
  code: string | null;
  name: string;
  programs: string[];
}

interface AccountCourse extends CourseOption {
  status: string;
}

const json = <T>(response: { body: unknown }): T => response.body as T;

describe('Cadastro do docente (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let jwt: JwtService;
  let http: ReturnType<typeof request>;
  const userIds: number[] = [];
  const partnerIds: number[] = [];
  let previousExposeDemoCode: string | undefined;

  const signUp = async (courseKeys: string[]): Promise<Signup> => {
    const email = `${randomUUID()}@cin.ufpe.br`;
    const body = {
      email,
      password: PASSWORD,
      name: 'Docente em análise',
      department: 'Centro de Informática',
      acceptedTermsVersion: TERMS_VERSION,
      courseKeys,
    };
    const sent = await http
      .post('/auth/register/professor/code')
      .send(body)
      .expect(200);
    const created = await http
      .post('/auth/register/professor')
      .send({ ...body, code: json<{ demoCode: string }>(sent).demoCode })
      .expect(201);
    const reply = json<{
      accessToken: string;
      user: { id: string };
    }>(created);
    const userId = Number(reply.user.id);
    userIds.push(userId);
    const professor = await db.professor.findUniqueOrThrow({
      where: { userId },
      select: { id: true },
    });
    return {
      email,
      token: reply.accessToken,
      userId,
      professorId: professor.id,
    };
  };

  const approve = (professorId: number) =>
    db.professor.update({
      where: { id: professorId },
      data: { signupStatus: SituacaoCadastro.APROVADO },
    });

  const authed = (token: string) => ({ Authorization: `Bearer ${token}` });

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
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    db = app.get(PrismaService);
    jwt = app.get(JwtService);
    http = request(app.getHttpServer());

    const inThirtyDays = new Date(Date.now() + 30 * 86_400_000);
    await db.academicCalendar.create({
      data: {
        semester: SEMESTER,
        isCurrent: true,
        startsAt: new Date(),
        endsAt: inThirtyDays,
        linkDeadline: inThirtyDays,
        midtermAt: inThirtyDays,
        finalAt: inThirtyDays,
      },
    });
    const catalogRow = (
      key: string,
      name: string,
      code: string | null,
      programs: string[],
    ) => ({
      key,
      code,
      name,
      workloadHours: 60,
      syllabus: `EMENTA SIGILOSA ${key}`,
      content: `CONTEUDO SIGILOSO ${key}`,
      programs: programs.map((program) => ({
        program,
        period: 1,
        kind: 'obrigatoria',
        theoryHours: 60,
        practiceHours: null,
        prerequisites: null,
        corequisites: null,
        page: 1,
      })),
      sourceProgram: 'CC',
      sourcePage: 1,
    });
    await db.catalogCourse.createMany({
      data: [
        catalogRow(REDES, `Redes ${PREFIX}`, null, ['EC']),
        catalogRow(BANCO, `Banco de Dados ${PREFIX}`, `${PREFIX}-IF1`, [
          'SI',
          'CC',
        ]),
        catalogRow(COMPILADORES, `Compiladores ${PREFIX}`, null, ['IA']),
        ...Array.from({ length: 40 }, (_, i) =>
          catalogRow(`${EXTRA_PREFIX}${i}`, `Extra ${i} ${PREFIX}`, null, [
            'CC',
          ]),
        ),
      ],
    });
  });

  afterAll(async () => {
    await db.course.deleteMany({ where: { semester: SEMESTER } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.catalogCourse.deleteMany({
      where: { key: { startsWith: PREFIX } },
    });
    await db.academicCalendar.delete({ where: { semester: SEMESTER } });
    await app.close();
    if (previousExposeDemoCode === undefined) {
      delete process.env.EXPOSE_DEMO_CODE;
    } else {
      process.env.EXPOSE_DEMO_CODE = previousExposeDemoCode;
    }
  });

  describe('validação das cadeiras', () => {
    const base = {
      email: 'sem-cadeira@cin.ufpe.br',
      password: PASSWORD,
      name: 'Docente',
      department: 'Centro de Informática',
      acceptedTermsVersion: TERMS_VERSION,
    };

    it.each([
      ['sem o campo', {}],
      ['vazia', { courseKeys: [] }],
    ])('recusa cadastro %s nas duas rotas', async (_, extra) => {
      await http
        .post('/auth/register/professor/code')
        .send({ ...base, ...extra })
        .expect(400)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toContain(NO_COURSE),
        );
      await http
        .post('/auth/register/professor')
        .send({ ...base, ...extra, code: '123456' })
        .expect(400)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toContain(NO_COURSE),
        );
    });

    it('recusa a mesma cadeira duas vezes', async () => {
      await http
        .post('/auth/register/professor/code')
        .send({ ...base, courseKeys: [BANCO, BANCO] })
        .expect(400)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toContain(
            'Uma cadeira foi escolhida mais de uma vez.',
          ),
        );
    });

    it('recusa chave que não existe no catálogo, no envio do código', async () => {
      await http
        .post('/auth/register/professor/code')
        .send({ ...base, courseKeys: [BANCO, `${PREFIX}-sumiu`] })
        .expect(400)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(UNKNOWN_COURSE),
        );
    });

    it('recusa chave que sumiu do catálogo no cadastro e não cria conta', async () => {
      const email = `${randomUUID()}@cin.ufpe.br`;
      const body = { ...base, email, courseKeys: [BANCO] };
      const sent = await http
        .post('/auth/register/professor/code')
        .send(body)
        .expect(200);

      await http
        .post('/auth/register/professor')
        .send({
          ...body,
          courseKeys: [BANCO, `${PREFIX}-sumiu`],
          code: json<{ demoCode: string }>(sent).demoCode,
        })
        .expect(400)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(UNKNOWN_COURSE),
        );
      await expect(
        db.user.findUnique({ where: { email } }),
      ).resolves.toBeNull();
    });
  });

  describe('cadastro em análise', () => {
    let pending: Signup;

    beforeAll(async () => {
      pending = await signUp([BANCO, COMPILADORES]);
    });

    it('cria a conta em análise, com as cadeiras gravadas', async () => {
      const professor = await db.professor.findUniqueOrThrow({
        where: { id: pending.professorId },
        select: {
          signupStatus: true,
          catalogCourses: {
            select: { catalogCourse: { select: { key: true } } },
          },
        },
      });

      expect(professor.signupStatus).toBe(SituacaoCadastro.EM_ANALISE);
      expect(
        professor.catalogCourses
          .map(({ catalogCourse }) => catalogCourse.key)
          .sort(),
      ).toEqual([BANCO, COMPILADORES].sort());
    });

    it('login e /auth/me dizem que o cadastro está em análise', async () => {
      await http
        .post('/auth/login')
        .send({ email: pending.email, password: PASSWORD })
        .expect(200)
        .expect((res) =>
          expect(
            json<{ user: { signupStatus: string } }>(res).user.signupStatus,
          ).toBe('PENDING'),
        );
      await http
        .get('/auth/me')
        .set(authed(pending.token))
        .expect(200)
        .expect((res) =>
          expect(json<{ signupStatus: string }>(res).signupStatus).toBe(
            'PENDING',
          ),
        );
    });

    it.each([
      ['demandas', '/demands/menu'],
      ['turmas', '/disciplines'],
      ['organizações', '/organizations'],
      ['projetos', '/projects'],
      ['painel', '/projects/1/panel'],
    ])('barra o docente em análise no portal de %s', async (_, path) => {
      await http
        .get(path)
        .set(authed(pending.token))
        .expect(403)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(NOT_VALIDATED),
        );
    });

    it('mostra a própria conta, com a situação e as cadeiras', async () => {
      await http
        .get('/account/me')
        .set(authed(pending.token))
        .expect(200)
        .expect((res) => {
          const account = json<{
            signupStatus: string;
            courses: CourseOption[];
          }>(res);
          expect(account.signupStatus).toBe('PENDING');
          expect(account.courses.map((course) => course.key)).toEqual([
            BANCO,
            COMPILADORES,
          ]);
          for (const course of account.courses) {
            expect(Object.keys(course).sort()).toEqual([
              'code',
              'key',
              'name',
              'programs',
              'status',
            ]);
          }
        });
    });

    it('troca a senha e a nova entra no login', async () => {
      const next = 'novaSenha456';
      await http
        .post('/account/me/password')
        .set(authed(pending.token))
        .send({ current: PASSWORD, next, confirm: next })
        .expect(204);
      await http
        .post('/auth/login')
        .send({ email: pending.email, password: next })
        .expect(200);
    });

    it('exclui a conta em análise e apaga as cadeiras escolhidas', async () => {
      await http
        .post('/account/me/delete')
        .set(authed(pending.token))
        .send({ typedEmail: pending.email })
        .expect(204);

      await expect(
        db.user.findUnique({ where: { id: pending.userId } }),
      ).resolves.toBeNull();
      await expect(
        db.professorCatalogCourse.count({
          where: { professorId: pending.professorId },
        }),
      ).resolves.toBe(0);
    });

    it('excluir com turma que fica anonimiza a conta e apaga as cadeiras', async () => {
      const anonymized = await signUp([REDES]);
      const colleague = await signUp([REDES]);
      await approve(colleague.professorId);
      const course = await db.course.create({
        data: {
          professorId: anonymized.professorId,
          name: 'Redes',
          code: `${PREFIX}-RED`,
          semester: SEMESTER,
          enrolledStudents: 20,
        },
      });
      await db.courseProfessor.create({
        data: { courseId: course.id, professorId: colleague.professorId },
      });

      await http
        .post('/account/me/delete')
        .set(authed(anonymized.token))
        .send({ typedEmail: anonymized.email })
        .expect(204);

      const user = await db.user.findUniqueOrThrow({
        where: { id: anonymized.userId },
        select: { email: true, professor: { select: { name: true } } },
      });
      expect(user.email.endsWith('@deleted.local')).toBe(true);
      expect(user.professor?.name).toBe('Docente que saiu da plataforma');
      await expect(
        db.professorCatalogCourse.count({
          where: { professorId: anonymized.professorId },
        }),
      ).resolves.toBe(0);
    });
  });

  describe('aprovação', () => {
    it('docente aprovado no banco entra com o mesmo token', async () => {
      const signup = await signUp([BANCO]);
      await http.get('/organizations').set(authed(signup.token)).expect(403);

      await approve(signup.professorId);

      await http.get('/organizations').set(authed(signup.token)).expect(200);
    });

    it('docente recusado segue barrado e vê a própria conta', async () => {
      const signup = await signUp([BANCO]);
      await db.professor.update({
        where: { id: signup.professorId },
        data: { signupStatus: SituacaoCadastro.RECUSADO },
      });

      await http
        .get('/disciplines')
        .set(authed(signup.token))
        .expect(403)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(NOT_VALIDATED),
        );
      await http
        .get('/account/me')
        .set(authed(signup.token))
        .expect(200)
        .expect((res) =>
          expect(json<{ signupStatus: string }>(res).signupStatus).toBe(
            'REJECTED',
          ),
        );
    });
  });

  describe('co-docente', () => {
    it('não convida quem não foi aprovado, com a mesma resposta de quem não tem conta', async () => {
      const owner = await signUp([BANCO]);
      await approve(owner.professorId);
      const pending = await signUp([BANCO]);
      const colleague = await signUp([BANCO]);
      await approve(colleague.professorId);
      const course = await db.course.create({
        data: {
          professorId: owner.professorId,
          name: 'Banco de Dados',
          code: `${PREFIX}-BD`,
          semester: SEMESTER,
          enrolledStudents: 30,
        },
      });

      const invite = (email: string) =>
        http
          .post(`/disciplines/${course.id}/co-teachers`)
          .set(authed(owner.token))
          .send({ email });

      await invite(pending.email)
        .expect(404)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(
            NO_TEACHER_WITH_EMAIL,
          ),
        );
      await invite(`${randomUUID()}@cin.ufpe.br`)
        .expect(404)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(
            NO_TEACHER_WITH_EMAIL,
          ),
        );
      await invite(colleague.email).expect(201);
    });
  });

  describe('escolha de cadeiras', () => {
    const catalogId = async (key: string) =>
      (
        await db.catalogCourse.findUniqueOrThrow({
          where: { key },
          select: { id: true },
        })
      ).id;

    const setCourse = async (
      professorId: number,
      key: string,
      status: SituacaoCadastro,
    ) => {
      await db.professorCatalogCourse.update({
        where: {
          professorId_catalogCourseId: {
            professorId,
            catalogCourseId: await catalogId(key),
          },
        },
        data: { status },
      });
    };

    const rowsOf = async (professorId: number) => {
      const rows = await db.professorCatalogCourse.findMany({
        where: { professorId },
        select: { status: true, catalogCourse: { select: { key: true } } },
      });
      return Object.fromEntries(
        rows.map((row) => [row.catalogCourse.key, row.status]),
      );
    };

    const putCourses = (token: string, courseKeys: string[]) =>
      http.put('/account/me/courses').set(authed(token)).send({ courseKeys });

    it('aprovada fica mesmo quando não vem na lista', async () => {
      const p = await signUp([BANCO, COMPILADORES]);
      await setCourse(p.professorId, BANCO, SituacaoCadastro.APROVADO);
      await approve(p.professorId);

      await putCourses(p.token, [COMPILADORES])
        .expect(200)
        .expect((res) => {
          const account = json<{ courses: AccountCourse[] }>(res);
          expect(
            account.courses.find((course) => course.key === BANCO)?.status,
          ).toBe('APPROVED');
        });

      expect((await rowsOf(p.professorId))[BANCO]).toBe(
        SituacaoCadastro.APROVADO,
      );
    });

    it('em análise que não veio sai; a que veio continua em análise', async () => {
      const p = await signUp([BANCO, COMPILADORES]);

      await putCourses(p.token, [COMPILADORES]).expect(200);

      expect(await rowsOf(p.professorId)).toEqual({
        [COMPILADORES]: SituacaoCadastro.EM_ANALISE,
      });
    });

    it('recusada que veio volta para análise; a que não veio sai', async () => {
      const p = await signUp([BANCO, COMPILADORES]);
      await setCourse(p.professorId, BANCO, SituacaoCadastro.RECUSADO);
      await setCourse(p.professorId, COMPILADORES, SituacaoCadastro.RECUSADO);

      await putCourses(p.token, [BANCO]).expect(200);

      expect(await rowsOf(p.professorId)).toEqual({
        [BANCO]: SituacaoCadastro.EM_ANALISE,
      });
    });

    it('cadeira nova entra em análise', async () => {
      const p = await signUp([BANCO]);

      await putCourses(p.token, [BANCO, REDES]).expect(200);

      expect(await rowsOf(p.professorId)).toEqual({
        [BANCO]: SituacaoCadastro.EM_ANALISE,
        [REDES]: SituacaoCadastro.EM_ANALISE,
      });
    });

    it('conta recusada volta para análise ao trocar as cadeiras', async () => {
      const p = await signUp([BANCO]);
      await db.professor.update({
        where: { id: p.professorId },
        data: { signupStatus: SituacaoCadastro.RECUSADO },
      });

      await putCourses(p.token, [BANCO])
        .expect(200)
        .expect((res) =>
          expect(json<{ signupStatus: string }>(res).signupStatus).toBe(
            'PENDING',
          ),
        );

      await expect(
        db.professor.findUniqueOrThrow({
          where: { id: p.professorId },
          select: { signupStatus: true },
        }),
      ).resolves.toEqual({ signupStatus: SituacaoCadastro.EM_ANALISE });
    });

    it('conta aprovada segue aprovada', async () => {
      const p = await signUp([BANCO]);
      await approve(p.professorId);

      await putCourses(p.token, [REDES])
        .expect(200)
        .expect((res) =>
          expect(json<{ signupStatus: string }>(res).signupStatus).toBe(
            'APPROVED',
          ),
        );
    });

    it('o total com as aprovadas: 40 passam, 41 não', async () => {
      const p = await signUp([`${EXTRA_PREFIX}0`]);
      await setCourse(
        p.professorId,
        `${EXTRA_PREFIX}0`,
        SituacaoCadastro.APROVADO,
      );
      const others = Array.from(
        { length: 39 },
        (_, i) => `${EXTRA_PREFIX}${i + 1}`,
      );
      const forty41 = [...others, BANCO];

      await putCourses(p.token, forty41)
        .expect(400)
        .expect((res) =>
          expect(json<{ message: string }>(res).message).toBe(
            'Com as cadeiras já aprovadas, o total passa de 40.',
          ),
        );

      await putCourses(p.token, others).expect(200);
      expect(Object.keys(await rowsOf(p.professorId))).toHaveLength(40);
    });

    it.each([
      ['vazia', []],
      ['com chave inexistente', [BANCO, `${PREFIX}-sumiu`]],
      ['com chave repetida', [BANCO, BANCO]],
    ])('recusa a lista %s', async (_, courseKeys) => {
      const p = await signUp([BANCO]);

      await putCourses(p.token, courseKeys).expect(400);

      expect(await rowsOf(p.professorId)).toEqual({
        [BANCO]: SituacaoCadastro.EM_ANALISE,
      });
    });

    it('aprovação gravada ao mesmo tempo não é desfeita pela troca', async () => {
      const p = await signUp([BANCO]);
      const bancoId = await catalogId(BANCO);
      const requests: Promise<{ status: number }>[] = [];

      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "professors" WHERE "id" = ${p.professorId} FOR UPDATE`;
        await tx.professorCatalogCourse.update({
          where: {
            professorId_catalogCourseId: {
              professorId: p.professorId,
              catalogCourseId: bancoId,
            },
          },
          data: { status: SituacaoCadastro.APROVADO },
        });
        await tx.professor.update({
          where: { id: p.professorId },
          data: { signupStatus: SituacaoCadastro.APROVADO },
        });
        requests.push(Promise.resolve(putCourses(p.token, [REDES])));
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      const [response] = await Promise.all(requests);

      expect(response.status).toBe(200);
      expect(await rowsOf(p.professorId)).toEqual({
        [BANCO]: SituacaoCadastro.APROVADO,
        [REDES]: SituacaoCadastro.EM_ANALISE,
      });
      await expect(
        db.professor.findUniqueOrThrow({
          where: { id: p.professorId },
          select: { signupStatus: true },
        }),
      ).resolves.toEqual({ signupStatus: SituacaoCadastro.APROVADO });
    });

    it('PATCH da conta segue aberto para quem está em análise', async () => {
      const p = await signUp([BANCO]);

      await http
        .patch('/account/me')
        .set(authed(p.token))
        .send({ name: 'Docente corrigido' })
        .expect(200)
        .expect((res) =>
          expect(json<{ name: string }>(res).name).toBe('Docente corrigido'),
        );
    });
  });

  describe('opções públicas do catálogo', () => {
    it('lista sem ementa nem conteúdo, em ordem de nome, sem login', async () => {
      const response = await http.get('/course-catalog/options').expect(200);
      const body = json<CourseOption[]>(response);
      const ours = body.filter(
        (option) =>
          option.key.startsWith(PREFIX) && !option.key.startsWith(EXTRA_PREFIX),
      );

      expect(ours).toEqual([
        {
          key: BANCO,
          code: `${PREFIX}-IF1`,
          name: `Banco de Dados ${PREFIX}`,
          programs: ['CC', 'SI'],
        },
        {
          key: COMPILADORES,
          code: null,
          name: `Compiladores ${PREFIX}`,
          programs: ['IA'],
        },
        {
          key: REDES,
          code: null,
          name: `Redes ${PREFIX}`,
          programs: ['EC'],
        },
      ]);
      expect(JSON.stringify(body)).not.toContain('SIGILOSA');
    });
  });

  describe('organização', () => {
    it('segue entrando no portal e na conta', async () => {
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
              focalName: 'Olga Focalina',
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

      await http.get('/org-portal/account').set(authed(token)).expect(200);
      await http.get('/org-portal/projects').set(authed(token)).expect(200);
    });
  });
});
