import {
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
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
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { AccountService } from './../src/modules/account/account.service';
import { DisciplinesService } from './../src/modules/disciplines/disciplines.service';

const SEMESTER = `e2e-${randomUUID()}`;
const STEPS = Object.values(EtapaProjeto);
const { ENVIADA, EM_NEGOCIACAO, REGISTRADA, RECUSADA, DESISTIDA } =
  EstagioProjeto;
const NEUTRAL_PROFESSOR = 'Docente que saiu da plataforma';

interface Account {
  id: number;
  userId: number;
  email: string;
  token: string;
}

describe('Exclusão de conta (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let jwt: JwtService;
  const partnerIds: number[] = [];
  const userIds: number[] = [];

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.listen(0, '127.0.0.1');
    db = app.get(PrismaService);
    jwt = app.get(JwtService);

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
  });

  afterAll(async () => {
    const demand = { partnerId: { in: partnerIds } };
    await db.project.deleteMany({ where: { demand } });
    await db.demand.deleteMany({ where: demand });
    await db.partner.deleteMany({ where: { id: { in: partnerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await db.academicCalendar.delete({ where: { semester: SEMESTER } });
    await app.close();
  });

  const tokenOf = (userId: number, email: string, role: Role) =>
    jwt.sign({ sub: String(userId), email, role });

  async function createProfessor(name = 'Aurora Zebral'): Promise<Account> {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.DOCENTE,
        professor: {
          create: {
            signupStatus: 'APROVADO',
            name,
            phone: '8191',
            photo: 'data:foto',
          },
        },
      },
      include: { professor: true },
    });
    userIds.push(user.id);
    return {
      id: user.professor!.id,
      userId: user.id,
      email,
      token: tokenOf(user.id, email, Role.PROFESSOR),
    };
  }

  async function createOrganization(
    classLimit: number | null = null,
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
            focalName: 'Olga Focalina',
            phone: '8133',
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
      userId: user.id,
      email,
      token: tokenOf(user.id, email, Role.ORGANIZATION),
    };
  }

  /** Cadastrada pelo L.E.I., nunca teve conta. */
  async function createPreregisteredPartner(): Promise<number> {
    const { id } = await db.partner.create({
      data: { name: `Pré ${randomUUID()}`, type: TipoParceiro.EMPRESA },
    });
    partnerIds.push(id);
    return id;
  }

  async function createDemand(
    partnerId: number,
    data: Partial<Prisma.DemandUncheckedCreateInput> = {},
  ): Promise<number> {
    const { id } = await db.demand.create({
      data: {
        partnerId,
        title: 'Demanda',
        problem: 'p',
        description: 'd',
        affectedAudience: 'a',
        ...data,
      },
    });
    return id;
  }

  async function createCourse(
    professorId: number,
    coTeacherIds: number[] = [],
  ): Promise<number> {
    const { id } = await db.course.create({
      data: {
        professorId,
        name: 'Turma',
        code: randomUUID(),
        semester: SEMESTER,
        enrolledStudents: 30,
        coTeachers: {
          create: coTeacherIds.map((id) => ({ professorId: id })),
        },
      },
    });
    return id;
  }

  async function createProject(
    partnerId: number,
    courseId: number,
    options: {
      registered: boolean;
      doneSteps?: number;
      demandId?: number;
      data?: Partial<Prisma.ProjectUncheckedCreateInput>;
    },
  ): Promise<{ id: number; demandId: number }> {
    const demandId = options.demandId ?? (await createDemand(partnerId));
    const doneSteps = options.doneSteps ?? (options.registered ? 3 : 2);
    const { id } = await db.project.create({
      data: {
        demandId,
        courseId,
        title: 'Projeto',
        stage: options.registered ? REGISTRADA : EM_NEGOCIACAO,
        message: 'mensagem',
        proposalSections: { create: { title: 't', text: 'x', order: 1 } },
        ...options.data,
        milestones: {
          create: STEPS.map((step, index) => ({
            step,
            dueAt: new Date(),
            doneAt: index < doneSteps ? new Date() : null,
            note: 'anotação',
          })),
        },
      },
    });
    return { id, demandId };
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
      .set('Authorization', `Bearer ${account.token}`)
      .send(body)
      .then((response) => response);

  const deleteProfessor = (account: Account) =>
    send('post', '/account/me/delete', account, { typedEmail: account.email });
  const deleteOrganization = (account: Account) =>
    send('post', '/org-portal/account/delete', account, {
      typedEmail: account.email,
    });

  const propose = (account: Account, demandId: number, courseId: number) =>
    send('post', '/projects/proposals', account, { demandId, courseId });
  const accept = (account: Account, id: number) =>
    send('post', `/org-portal/proposals/${id}/accept`, account);
  const withdraw = (account: Account, id: number) =>
    send('delete', `/projects/${id}/withdraw`, account);
  const register = (account: Account, id: number) =>
    send('patch', `/projects/${id}/milestones/sigaa`, account, {
      sigaaCode: 'S1',
    });

  const projectStages = async (ids: number[]) => {
    const rows = await db.project.findMany({
      where: { id: { in: ids } },
      select: { id: true, stage: true },
    });
    return ids.map((id) => rows.find((row) => row.id === id)?.stage);
  };
  const lockPartner = (id: number): [string, unknown[]] => [
    'SELECT 1 FROM partners WHERE id = $1 FOR UPDATE',
    [id],
  ];
  const stageOf = async (demandId: number) =>
    (await db.demand.findUniqueOrThrow({ where: { id: demandId } })).stage;
  const inMenu = async (reader: Account, demandId: number) => {
    const response = await send('get', '/demands/menu', reader);
    return (response.body as { id: string }[]).some(
      ({ id }) => id === String(demandId),
    );
  };

  async function waitForBlocked(count: number): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt++) {
      const [row] = await db.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      if (row.blocked >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Esperava ${count} pedidos parados numa trava.`);
  }

  /**
   * Executa `sql` numa transação aberta, dispara os pedidos em ordem, cada um
   * só depois de o anterior parar na trava, e então confirma a transação.
   */
  async function raceAgainst<T>(
    [sql, params]: [string, unknown[]],
    requests: (() => Promise<T>)[],
  ): Promise<T[]> {
    const other = new Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query('BEGIN');
      await other.query(sql, params);
      const pending: Promise<T>[] = [];
      for (const start of requests) {
        pending.push(start());
        await waitForBlocked(pending.length);
      }
      await other.query('COMMIT');
      return await Promise.all(pending);
    } finally {
      await other.end();
    }
  }

  describe('docente', () => {
    it('apaga só o que é dele e deixa SIGAA, co-docente e os outros intactos', async () => {
      const org = await createOrganization();
      const leaving = await createProfessor();
      const colleague = await createProfessor('Bento Quixaba');
      const outsider = await createProfessor('Aurora Zebral');

      const alone = await createCourse(leaving.id);
      const empty = await createCourse(leaving.id);
      const shared = await createCourse(leaving.id, [colleague.id]);
      const asCoTeacher = await createCourse(colleague.id, [leaving.id]);
      const outside = await createCourse(outsider.id);
      const outsideEmpty = await createCourse(outsider.id);

      const pre = { registered: false };
      const registered = { registered: true };
      const aloneRegistered = await createProject(org.id, alone, registered);
      const alonePre = await createProject(org.id, alone, pre);
      const kept = [
        aloneRegistered,
        await createProject(org.id, shared, pre),
        await createProject(org.id, shared, registered),
        await createProject(org.id, asCoTeacher, pre),
        await createProject(org.id, outside, pre),
      ].map(({ id }) => id);

      const open = await createDemand(org.id, {
        reviewedBy: 'Aurora Zebral, L.E.I.',
      });
      for (const teacher of [leaving, outsider]) {
        await db.demandQuestion.createMany({
          data: [
            { demandId: open, teacherId: teacher.id, text: 'pendente' },
            {
              demandId: open,
              teacherId: teacher.id,
              text: 'respondida',
              answerText: 'r',
            },
          ],
        });
        await db.demandWatcher.create({
          data: { demandId: open, professorId: teacher.id },
        });
        await db.demandInvitation.create({
          data: {
            demandId: open,
            professorId: teacher.id,
            fromName: 'Aurora Zebral',
            message: 'm',
          },
        });
      }

      expect((await deleteProfessor(leaving)).status).toBe(204);

      expect(await projectStages([...kept, alonePre.id])).toEqual([
        REGISTRADA,
        EM_NEGOCIACAO,
        REGISTRADA,
        EM_NEGOCIACAO,
        EM_NEGOCIACAO,
        DESISTIDA,
      ]);
      expect(
        await db.project.findUnique({
          where: { id: alonePre.id },
          include: { proposalSections: true },
        }),
      ).toMatchObject({
        message: null,
        endedAt: expect.any(Date) as Date,
        endedBy: 'DOCENTE',
        endReason: null,
        proposalSections: [],
      });
      expect(
        await db.proposalSection.count({ where: { projectId: { in: kept } } }),
      ).toBe(kept.length);
      expect(await inMenu(outsider, alonePre.demandId)).toBe(true);

      const courses = await db.course.findMany({
        where: {
          semester: SEMESTER,
          professorId: { in: [leaving.id, outsider.id] },
        },
        orderBy: { id: 'asc' },
      });
      expect(courses.map(({ id }) => id)).toEqual([
        alone,
        shared,
        outside,
        outsideEmpty,
      ]);
      expect(courses).not.toContainEqual(
        expect.objectContaining({ id: empty }),
      );

      const withNotes = await db.projectMilestone.groupBy({
        by: ['projectId'],
        where: {
          projectId: { in: [...kept, alonePre.id] },
          note: { not: null },
        },
        orderBy: { projectId: 'asc' },
      });
      expect(withNotes.map(({ projectId }) => projectId)).toEqual(
        kept.filter((id) => id !== aloneRegistered.id),
      );

      const ofBoth = {
        where: { demandId: open },
        orderBy: { id: 'asc' as const },
      };
      expect(
        (await db.demandQuestion.findMany(ofBoth)).map((question) => [
          question.teacherId,
          question.text,
        ]),
      ).toEqual([
        [leaving.id, 'respondida'],
        [outsider.id, 'pendente'],
        [outsider.id, 'respondida'],
      ]);
      expect(
        await db.demandWatcher.findMany({ where: { demandId: open } }),
      ).toEqual([expect.objectContaining({ professorId: outsider.id })]);
      // Assinatura é texto sem dono: um homônimo não pode perder a dele.
      expect(await db.demandInvitation.findMany(ofBoth)).toEqual([
        expect.objectContaining({
          professorId: outsider.id,
          fromName: 'Aurora Zebral',
        }),
      ]);
      expect(await db.demand.findUnique({ where: { id: open } })).toMatchObject(
        { reviewedBy: 'Aurora Zebral, L.E.I.' },
      );

      expect(
        await db.professor.findUnique({ where: { id: leaving.id } }),
      ).toMatchObject({ name: NEUTRAL_PROFESSOR, phone: null, photo: null });
      expect(
        await db.professor.findUnique({ where: { id: outsider.id } }),
      ).toMatchObject({ name: 'Aurora Zebral', phone: '8191' });
      expect(
        await db.courseProfessor.findMany({
          where: { courseId: { in: [shared, asCoTeacher] } },
        }),
      ).toEqual([{ courseId: shared, professorId: colleague.id }]);
      expect((await send('get', '/auth/me', leaving)).status).toBe(401);
    });

    it('apaga só os textos de quem saiu na turma dividida com um colega', async () => {
      const org = await createOrganization(9);
      const leaving = await createProfessor();
      const colleague = await createProfessor('Bento Quixaba');
      const course = await createCourse(colleague.id, [leaving.id]);
      const ids: Record<string, number> = {};
      for (const [name, author] of Object.entries({ leaving, colleague })) {
        for (const ending of ['open', 'ended']) {
          const proposal = await send('post', '/projects/proposals', author, {
            demandId: await createDemand(org.id),
            courseId: course,
            message: `mensagem de ${name}`,
          });
          const { id } = proposal.body as { id: number };
          ids[`${name} ${ending}`] = id;
          if (ending === 'ended') {
            const path = `/projects/${id}/withdraw`;
            const body = { reason: `motivo de ${name}` };
            await send('delete', path, author, body);
          }
        }
      }

      expect((await deleteProfessor(leaving)).status).toBe(204);

      const textsOf = async (name: string) =>
        db.project.findUnique({
          where: { id: ids[name] },
          select: { stage: true, message: true, endReason: true },
        });
      const none = { message: null, endReason: null };
      expect(await textsOf('leaving open')).toEqual({
        stage: ENVIADA,
        ...none,
      });
      expect(await textsOf('leaving ended')).toEqual({
        stage: DESISTIDA,
        ...none,
      });
      expect(await textsOf('colleague open')).toMatchObject({
        message: 'mensagem de colleague',
      });
      expect(await textsOf('colleague ended')).toMatchObject({
        message: 'mensagem de colleague',
        endReason: 'motivo de colleague',
      });
      const body = JSON.stringify(
        (await send('get', '/projects', colleague)).body,
      );
      expect(body).not.toContain('AuthorId');
    });

    it('não toca na turma abandonada de quem não tem relação com ele', async () => {
      const org = await createOrganization();
      const gone = await createProfessor();
      const course = await createCourse(gone.id);
      const project = await createProject(org.id, course, {
        registered: false,
      });
      await db.user.update({
        where: { id: gone.userId },
        data: { email: `${randomUUID()}@deleted.local` },
      });

      await deleteProfessor(await createProfessor());

      expect(await projectStages([project.id])).toEqual([EM_NEGOCIACAO]);
    });

    it('guarda o projeto registrado no SIGAA durante a exclusão', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const course = await createCourse(professor.id);
      const project = await createProject(org.id, course, {
        registered: false,
      });

      const responses = await raceAgainst(lockPartner(org.id), [
        () => register(professor, project.id),
        () => deleteProfessor(professor),
      ]);

      expect(responses.map(({ status }) => status)).toEqual([200, 204]);
      expect(await projectStages([project.id])).toEqual([REGISTRADA]);
    });

    it('libera a demanda quando responsável e último co-docente saem juntos', async () => {
      const org = await createOrganization();
      const owner = await createProfessor();
      const coTeacher = await createProfessor();
      const reader = await createProfessor();
      const course = await createCourse(owner.id, [coTeacher.id]);
      const project = await createProject(org.id, course, {
        registered: false,
      });

      const responses = await raceAgainst(
        ['SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', [course]],
        [() => deleteProfessor(owner), () => deleteProfessor(coTeacher)],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 204]);
      expect(await projectStages([project.id])).toEqual([DESISTIDA]);
      expect(await inMenu(reader, project.demandId)).toBe(true);
    });

    it('desiste da proposta que chegou junto com a exclusão', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const course = await createCourse(professor.id);
      const demandId = await createDemand(org.id);

      const responses = await raceAgainst(
        ['SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', [course]],
        [
          () => propose(professor, demandId, course),
          () => deleteProfessor(professor),
        ],
      );

      expect(responses.map(({ status }) => status)).toEqual([201, 204]);
      expect(await db.project.findMany({ where: { demandId } })).toEqual([
        expect.objectContaining({ stage: DESISTIDA }),
      ]);
    });

    it('recusa com 404 a edição que chegou durante a exclusão', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      await createProject(org.id, await createCourse(professor.id), {
        registered: true,
      });

      const [deletion, edition] = await raceAgainst(
        ['SELECT 1 FROM professors WHERE id = $1 FOR UPDATE', [professor.id]],
        [
          () => deleteProfessor(professor),
          () =>
            send('patch', '/account/me', professor, {
              name: 'Aurora de Volta',
              phone: '8199',
            }),
        ],
      );

      expect([deletion.status, edition.status]).toEqual([204, 404]);
      expect(
        await db.professor.findUnique({ where: { id: professor.id } }),
      ).toMatchObject({ name: NEUTRAL_PROFESSOR, phone: null });
    });

    it('responde 404 ao segundo clique em excluir', async () => {
      const professor = await createProfessor();

      const responses = await raceAgainst(
        ['SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [professor.userId]],
        [() => deleteProfessor(professor), () => deleteProfessor(professor)],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 404]);
    });

    it('responde 404 quando a conta some no meio da leitura do cadastro', async () => {
      const { userId, email } = await createProfessor();
      const other = new Client({ connectionString: process.env.DATABASE_URL });
      await other.connect();
      try {
        // O Prisma lê o docente e depois o usuário. A trava na tabela segura a
        // segunda leitura até a exclusão ser confirmada.
        await other.query('BEGIN');
        await other.query('DELETE FROM users WHERE id = $1', [userId]);
        await other.query('LOCK TABLE users IN ACCESS EXCLUSIVE MODE');
        const deletion = app
          .get(AccountService)
          .deleteAccount(String(userId), { typedEmail: email });
        const refused =
          expect(deletion).rejects.toBeInstanceOf(NotFoundException);
        await waitForBlocked(1);
        await other.query('COMMIT');
        await refused;
      } finally {
        await other.end();
      }
    });

    it.each([
      [
        'a própria conta',
        (_: number, leaving: Account) =>
          app.get(AccountService).get(String(leaving.userId)),
        /não encontrado/,
      ],
      [
        'a turma dividida com quem sai',
        (course: number, _: Account, owner: Account) =>
          app.get(DisciplinesService).get(String(owner.userId), course),
        undefined,
      ],
    ])(
      'não quebra a leitura de %s durante a exclusão',
      async (_, read, refusal) => {
        const owner = await createProfessor();
        const leaving = await createProfessor();
        const course = await createCourse(owner.id, [leaving.id]);
        const other = new Client({
          connectionString: process.env.DATABASE_URL,
        });
        await other.connect();
        try {
          await other.query('BEGIN');
          await other.query('DELETE FROM users WHERE id = $1', [
            leaving.userId,
          ]);
          await other.query('LOCK TABLE users IN ACCESS EXCLUSIVE MODE');
          const reading = read(course, leaving, owner);
          const checked = refusal
            ? expect(reading).rejects.toThrow(refusal)
            : expect(reading).resolves.toMatchObject({ coTeachers: [] });
          await waitForBlocked(1);
          await other.query('COMMIT');
          await checked;
        } finally {
          await other.end();
        }
      },
    );

    it('impede remover o último co-docente depois que o responsável saiu', async () => {
      const owner = await createProfessor();
      const coTeacher = await createProfessor();
      const course = await createCourse(owner.id, [coTeacher.id]);
      const path = `/disciplines/${course}/co-teachers/${coTeacher.email}`;
      await deleteProfessor(owner);

      const response = await send('delete', path, coTeacher);

      expect(response.status).toBe(409);
      expect((response.body as { message: string }).message).toMatch(
        /Convide outro docente/,
      );
      expect(
        await db.courseProfessor.count({ where: { courseId: course } }),
      ).toBe(1);
    });

    it('impede remover o último co-docente enquanto o responsável sai', async () => {
      const owner = await createProfessor();
      const coTeacher = await createProfessor();
      const course = await createCourse(owner.id, [coTeacher.id]);
      const path = `/disciplines/${course}/co-teachers/${coTeacher.email}`;

      const responses = await raceAgainst(
        ['SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', [course]],
        [() => deleteProfessor(owner), () => send('delete', path, coTeacher)],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 409]);
      expect(
        await db.courseProfessor.count({ where: { courseId: course } }),
      ).toBe(1);
    });

    it('não vincula à turma o colega que está saindo', async () => {
      const org = await createOrganization();
      const owner = await createProfessor();
      const leaving = await createProfessor();
      // O projeto registrado faz a conta ser anonimizada, e não apagada.
      await createProject(org.id, await createCourse(leaving.id), {
        registered: true,
      });
      const course = await createCourse(owner.id);

      const responses = await raceAgainst(
        ['SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [leaving.userId]],
        [
          () => deleteProfessor(leaving),
          () =>
            send('post', `/disciplines/${course}/co-teachers`, owner, {
              email: leaving.email,
            }),
        ],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 404]);
      expect(
        await db.courseProfessor.count({ where: { courseId: course } }),
      ).toBe(0);
    });

    it('não guarda a anotação enviada durante a exclusão', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const project = await createProject(
        org.id,
        await createCourse(professor.id),
        { registered: true },
      );

      const responses = await raceAgainst(lockPartner(org.id), [
        () => deleteProfessor(professor),
        () =>
          send(
            'patch',
            `/projects/${project.id}/milestones/midterm`,
            professor,
            { note: 'tarde demais' },
          ),
      ]);

      expect(responses.map(({ status }) => status)).toEqual([204, 404]);
      expect(
        await db.projectMilestone.count({
          where: { projectId: project.id, note: { not: null } },
        }),
      ).toBe(0);
    });
  });

  describe('projeto registrado quando o docente sai', () => {
    const registered = {
      registered: true,
      data: { sigaaCode: 'EXT-123' },
    };
    const projectOf = (id: number) =>
      db.project.findUniqueOrThrow({
        where: { id },
        include: { proposalSections: true },
      });
    const reachableIn = async (path: string, account: Account) =>
      (await send('get', path, account)).body as { pausedAt?: string }[];

    it('pausa, mantém o registro e devolve a demanda ao cardápio', async () => {
      const org = await createOrganization();
      const leaving = await createProfessor();
      const reader = await createProfessor();
      const demandId = await createDemand(org.id, {
        stage: EtapaSubmissao.PUBLICADA,
      });
      const { id } = await createProject(
        org.id,
        await createCourse(leaving.id),
        {
          ...registered,
          demandId,
        },
      );
      expect(await inMenu(reader, demandId)).toBe(false);

      expect((await deleteProfessor(leaving)).status).toBe(204);

      expect(await projectOf(id)).toMatchObject({
        stage: REGISTRADA,
        pausedAt: expect.any(Date) as Date,
        sigaaCode: 'EXT-123',
        endedAt: null,
        proposalSections: [{ text: 'x' }],
      });
      expect(await inMenu(reader, demandId)).toBe(true);
      const pausedAt = (await projectOf(id)).pausedAt!.toISOString();
      expect((await reachableIn('/org-portal/projects', org))[0]).toMatchObject(
        {
          stage: 'registered',
          pausedAt,
        },
      );
      const demands = (await send('get', '/org-portal/demands', org)).body as {
        id: string;
        stage: string;
        projects: object[];
      }[];
      expect(demands.find((d) => d.id === String(demandId))).toMatchObject({
        stage: 'open',
        projects: [{ pausedAt }],
      });

      const proposal = await propose(
        reader,
        demandId,
        await createCourse(reader.id),
      );
      expect(proposal.status).toBe(201);
      expect(proposal.body).not.toHaveProperty('pausedAt');
      expect(
        (await accept(org, (proposal.body as { id: number }).id)).status,
      ).toBe(200);
    });

    it('só pausa quando sai o último docente da turma', async () => {
      const org = await createOrganization();
      const owner = await createProfessor();
      const coTeacher = await createProfessor();
      const course = await createCourse(owner.id, [coTeacher.id]);
      const { id } = await createProject(org.id, course, registered);

      expect((await deleteProfessor(owner)).status).toBe(204);

      expect((await projectOf(id)).pausedAt).toBeNull();
      expect(
        (await send('get', `/projects/${id}`, coTeacher)).body,
      ).not.toHaveProperty('pausedAt');

      expect((await deleteProfessor(coTeacher)).status).toBe(204);

      expect((await projectOf(id)).pausedAt).toBeInstanceOf(Date);
    });

    it('não pausa o projeto encerrado', async () => {
      const org = await createOrganization();
      const leaving = await createProfessor();
      const { id } = await createProject(
        org.id,
        await createCourse(leaving.id),
        { ...registered, doneSteps: STEPS.length },
      );

      expect((await deleteProfessor(leaving)).status).toBe(204);

      expect((await projectOf(id)).pausedAt).toBeNull();
    });

    it('não devolve ao cardápio a demanda de organização que também saiu', async () => {
      const org = await createOrganization();
      const leaving = await createProfessor();
      const reader = await createProfessor();
      const demandId = await createDemand(org.id, {
        stage: EtapaSubmissao.PUBLICADA,
      });
      const { id } = await createProject(
        org.id,
        await createCourse(leaving.id),
        {
          ...registered,
          demandId,
        },
      );
      expect((await deleteOrganization(org)).status).toBe(204);

      expect((await deleteProfessor(leaving)).status).toBe(204);

      expect((await projectOf(id)).pausedAt).toBeInstanceOf(Date);
      expect(await stageOf(demandId)).toBe(EtapaSubmissao.RASCUNHO);
      expect(await inMenu(reader, demandId)).toBe(false);
    });
  });

  describe('demandas da organização que sai', () => {
    it('tira do cardápio as sem projeto, apaga os avisos e poupa as outras', async () => {
      const org = await createOrganization();
      const otherOrg = await createOrganization();
      const preregistered = await createPreregisteredPartner();
      const professor = await createProfessor();
      const reader = await createProfessor();
      const course = await createCourse(professor.id);

      const withoutProject = [
        await createDemand(org.id, { stage: EtapaSubmissao.PUBLICADA }),
        await createDemand(org.id, { stage: EtapaSubmissao.EM_TRIAGEM }),
        await createDemand(org.id, { stage: EtapaSubmissao.AJUSTE_PEDIDO }),
      ];
      const project = await createProject(org.id, course, {
        registered: false,
      });
      const spared = [
        await createDemand(otherOrg.id),
        await createDemand(preregistered),
      ];
      for (const demandId of [project.demandId, ...withoutProject, ...spared]) {
        await db.demandWatcher.create({
          data: { demandId, professorId: reader.id },
        });
      }

      expect((await deleteOrganization(org)).status).toBe(204);

      for (const demandId of withoutProject) {
        expect(await stageOf(demandId)).toBe(EtapaSubmissao.RASCUNHO);
        expect(await inMenu(reader, demandId)).toBe(false);
      }
      expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.PUBLICADA);
      expect(
        (await send('get', `/projects/${project.id}`, professor)).status,
      ).toBe(200);
      for (const demandId of spared) {
        expect(await inMenu(reader, demandId)).toBe(true);
      }
      const watched = await db.demandWatcher.findMany({
        where: { professorId: reader.id },
        orderBy: { demandId: 'asc' },
      });
      expect(watched.map(({ demandId }) => demandId)).toEqual(spared);
      expect(
        (await send('post', `/demands/${project.demandId}/watch`, reader))
          .status,
      ).toBe(400);
    });

    it('encerra as propostas sem resposta e some do cardápio mesmo com lugar', async () => {
      const org = await createOrganization(5);
      const otherOrg = await createOrganization(5);
      const professor = await createProfessor();
      const reader = await createProfessor();
      const course = await createCourse(professor.id);
      const pre = { registered: false };
      const sent = { ...pre, data: { stage: ENVIADA } };
      const alone = await createProject(org.id, course, sent);
      const accepted = await createProject(org.id, course, pre);
      const alongside = await createProject(
        org.id,
        await createCourse(professor.id),
        { ...sent, demandId: accepted.demandId },
      );
      const withdrawn = await createProject(org.id, course, pre);
      await withdraw(professor, withdrawn.id);
      const refused = await createProject(org.id, course, {
        ...pre,
        data: {
          stage: RECUSADA,
          endedBy: 'ORGANIZACAO',
          endReason: 'escrito pela Olga',
        },
      });
      const spared = await createProject(otherOrg.id, course, sent);
      expect(await inMenu(reader, accepted.demandId)).toBe(true);

      expect((await deleteOrganization(org)).status).toBe(204);

      const all = [alone, accepted, alongside, withdrawn, refused, spared];
      expect(await projectStages(all.map(({ id }) => id))).toEqual([
        DESISTIDA,
        EM_NEGOCIACAO,
        DESISTIDA,
        DESISTIDA,
        RECUSADA,
        ENVIADA,
      ]);

      const list = (await send('get', '/projects', professor)).body as {
        id: number;
        organizationDeparted?: true;
      }[];
      expect(
        all.map(({ id }) => {
          const found = list.find((project) => project.id === id)!;
          return 'organizationDeparted' in found
            ? found.organizationDeparted
            : 'omitido';
        }),
      ).toEqual([true, true, true, true, true, 'omitido']);
      const detail = await send('get', `/projects/${alone.id}`, professor);
      expect(detail.body).toMatchObject({
        stage: 'withdrawn',
        endedBy: 'organization',
        endedAt: expect.any(String) as string,
        message: 'mensagem',
        organizationDeparted: true,
      });
      for (const { id } of [alone, refused]) {
        expect(
          (await send('get', `/projects/${id}`, professor)).body,
        ).not.toHaveProperty('endReason');
      }

      // A demanda da turma aceita segue publicada, mas ninguém mais entra.
      expect(await stageOf(accepted.demandId)).toBe(EtapaSubmissao.PUBLICADA);
      for (const { demandId } of [alone, accepted, withdrawn, refused]) {
        expect(await inMenu(reader, demandId)).toBe(false);
      }
      const late = await propose(
        reader,
        accepted.demandId,
        await createCourse(reader.id),
      );
      expect(late.status).toBe(422);
      expect(late.body).toMatchObject({
        message: 'A organização saiu da plataforma e não recebe mais turmas.',
      });
      await withdraw(professor, accepted.id);
      expect(await stageOf(accepted.demandId)).toBe(EtapaSubmissao.RASCUNHO);
    });

    it('tira o nome do representante só do que é da organização dele', async () => {
      const org = await createOrganization();
      const otherOrg = await createOrganization();
      const professor = await createProfessor();
      const traces: number[] = [];
      for (const { id } of [org, otherOrg]) {
        const demandId = await createDemand(id);
        traces.push(demandId);
        await db.demandQuestion.create({
          data: {
            demandId,
            teacherId: professor.id,
            text: 'q',
            answerText: 'r',
            answeredBy: 'Olga Focalina, ONG',
          },
        });
        await db.demandInvitation.create({
          data: {
            demandId,
            professorId: professor.id,
            fromName: 'Olga Focalina',
            message: 'm',
          },
        });
      }

      const [deletion, answer] = await raceAgainst(
        ['SELECT 1 FROM partners WHERE id = $1 FOR UPDATE', [org.id]],
        [
          () => deleteOrganization(org),
          async () => {
            const question = await db.demandQuestion.findFirstOrThrow({
              where: { demandId: traces[0] },
            });
            const path = `/org-portal/demands/${traces[0]}/questions/${question.id}/answer`;
            return send('post', path, org, { text: 'outra resposta' });
          },
        ],
      );
      expect([deletion.status, answer.status]).toEqual([204, 404]);

      const ofBoth = {
        where: { demandId: { in: traces } },
        orderBy: { demandId: 'asc' as const },
      };
      const questions = await db.demandQuestion.findMany(ofBoth);
      expect(questions[0]).toMatchObject({ answerText: 'r' });
      expect(questions[0].answeredBy).toMatch(
        /^Representante que saiu da plataforma, /,
      );
      expect(questions[1].answeredBy).toBe('Olga Focalina, ONG');
      const invitations = await db.demandInvitation.findMany(ofBoth);
      expect(invitations.map(({ fromName }) => fromName)).toEqual([
        'Representante que saiu da plataforma',
        'Olga Focalina',
      ]);
    });

    it.each([
      [
        'o docente desiste',
        (professor: Account, projectId: number) =>
          send('delete', `/projects/${projectId}/withdraw`, professor),
      ],
      [
        'o docente exclui a conta',
        (professor: Account) => deleteProfessor(professor),
      ],
    ])('não devolve a demanda ao cardápio quando %s', async (_, leave) => {
      const org = await createOrganization();
      const preregistered = await createPreregisteredPartner();
      const professor = await createProfessor();
      const reader = await createProfessor();
      const course = await createCourse(professor.id);
      const project = await createProject(org.id, course, {
        registered: false,
      });
      const spared = await createProject(preregistered, course, {
        registered: false,
      });
      const elsewhere = await createProject(
        org.id,
        await createCourse(reader.id),
        { registered: false },
      );
      await deleteOrganization(org);

      expect((await leave(professor, spared.id)).status).toBe(204);
      await leave(professor, project.id);

      expect(
        await projectStages([project.id, spared.id, elsewhere.id]),
      ).toEqual([DESISTIDA, DESISTIDA, EM_NEGOCIACAO]);
      expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.RASCUNHO);
      expect(await stageOf(elsewhere.demandId)).toBe(EtapaSubmissao.PUBLICADA);
      expect(await inMenu(reader, spared.demandId)).toBe(true);
    });

    it('desistir de um projeto não mexe nos outros da mesma turma', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const course = await createCourse(professor.id);
      const pre = { registered: false };
      const dropped = await createProject(org.id, course, pre);
      const other = await createProject(org.id, course, pre);

      expect((await withdraw(professor, dropped.id)).status).toBe(204);

      expect(await projectStages([dropped.id, other.id])).toEqual([
        DESISTIDA,
        EM_NEGOCIACAO,
      ]);
    });

    describe('com projeto encerrado', () => {
      const closed = { registered: true, doneSteps: STEPS.length };
      const readyToClose = { registered: true, doneSteps: STEPS.length - 1 };

      const closeProject = (professor: Account, projectId: number) =>
        send('patch', `/projects/${projectId}/milestones/closing`, professor, {
          outcome: { summary: 'Entregue', adoption: 'in_use' },
        });

      it('tira do cardápio a demanda que só tem projeto encerrado', async () => {
        const org = await createOrganization();
        const otherOrg = await createOrganization();
        const professor = await createProfessor();
        const reader = await createProfessor();
        const course = await createCourse(professor.id);
        const finished = await createProject(org.id, course, closed);
        const resumed = await createProject(org.id, course, closed);
        const open = await createProject(org.id, course, {
          registered: false,
          demandId: resumed.demandId,
        });
        const spared = await createProject(otherOrg.id, course, closed);
        expect(await inMenu(reader, finished.demandId)).toBe(true);

        expect((await deleteOrganization(org)).status).toBe(204);

        expect(await stageOf(finished.demandId)).toBe(EtapaSubmissao.RASCUNHO);
        expect(await inMenu(reader, finished.demandId)).toBe(false);
        expect(await stageOf(resumed.demandId)).toBe(EtapaSubmissao.PUBLICADA);
        expect(await inMenu(reader, spared.demandId)).toBe(true);
        expect(
          (await send('get', `/projects/${finished.id}`, professor)).status,
        ).toBe(200);

        expect((await withdraw(professor, open.id)).status).toBe(204);
        expect(await stageOf(resumed.demandId)).toBe(EtapaSubmissao.RASCUNHO);
        expect(await projectStages([finished.id, resumed.id])).toEqual([
          REGISTRADA,
          REGISTRADA,
        ]);
      });

      it('encerrar só devolve ao cardápio a demanda de quem continua', async () => {
        const org = await createOrganization();
        const otherOrg = await createOrganization();
        const professor = await createProfessor();
        const reader = await createProfessor();
        const course = await createCourse(professor.id);
        const project = await createProject(org.id, course, readyToClose);
        const spared = await createProject(otherOrg.id, course, readyToClose);
        const shared = await createProject(org.id, course, readyToClose);
        await createProject(org.id, course, {
          registered: false,
          demandId: shared.demandId,
        });
        await deleteOrganization(org);
        expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.PUBLICADA);

        for (const { id } of [project, spared, shared]) {
          expect((await closeProject(professor, id)).status).toBe(200);
        }

        expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.RASCUNHO);
        expect(await inMenu(reader, project.demandId)).toBe(false);
        expect(await inMenu(reader, spared.demandId)).toBe(true);
        expect(await stageOf(shared.demandId)).toBe(EtapaSubmissao.PUBLICADA);
      });

      it.each([
        ['encerramento primeiro', false],
        ['organização primeiro', true],
      ])('encerramento simultâneo, %s', async (_, organizationFirst) => {
        const org = await createOrganization();
        const professor = await createProfessor();
        const course = await createCourse(professor.id);
        const project = await createProject(org.id, course, readyToClose);
        const actions = [
          () => closeProject(professor, project.id),
          () => deleteOrganization(org),
        ];

        const responses = await raceAgainst(
          lockPartner(org.id),
          organizationFirst ? actions.reverse() : actions,
        );

        expect(responses.every(({ status }) => status < 300)).toBe(true);
        expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.RASCUNHO);
      });
    });

    describe('com um docente agindo no mesmo instante', () => {
      const proposalScenario = async () => {
        const org = await createOrganization();
        const professor = await createProfessor();
        const courseId = await createCourse(professor.id);
        const demandId = await createDemand(org.id);
        const sendProposal = () => propose(professor, demandId, courseId);
        return { org, demandId, sendProposal };
      };

      it('organização primeiro: a proposta recebe 404 e a demanda sai', async () => {
        const { org, demandId, sendProposal } = await proposalScenario();

        const responses = await raceAgainst(lockPartner(org.id), [
          () => deleteOrganization(org),
          sendProposal,
        ]);

        expect(responses.map(({ status }) => status)).toEqual([204, 404]);
        expect(await db.project.count({ where: { demandId } })).toBe(0);
        expect(await stageOf(demandId)).toBe(EtapaSubmissao.RASCUNHO);
      });

      it('docente primeiro: a proposta é encerrada e a demanda sai', async () => {
        const { org, demandId, sendProposal } = await proposalScenario();

        const responses = await raceAgainst(lockPartner(org.id), [
          sendProposal,
          () => deleteOrganization(org),
        ]);

        expect(responses.map(({ status }) => status)).toEqual([201, 204]);
        expect(await db.project.findMany({ where: { demandId } })).toEqual([
          expect.objectContaining({
            stage: DESISTIDA,
            endedBy: 'ORGANIZACAO',
          }),
        ]);
        expect(await stageOf(demandId)).toBe(EtapaSubmissao.RASCUNHO);
      });

      it.each([
        ['aceite primeiro', false, [200, 204], EM_NEGOCIACAO, 'PUBLICADA'],
        ['exclusão primeiro', true, [404, 204], DESISTIDA, 'RASCUNHO'],
      ])(
        'aceite e exclusão da organização, %s',
        async (_, deletionFirst, expected, stage, demandStage) => {
          const org = await createOrganization(3);
          const professor = await createProfessor();
          const demandId = await createDemand(org.id);
          const proposal = await propose(
            professor,
            demandId,
            await createCourse(professor.id),
          );
          const { id } = proposal.body as { id: number };
          const actions = [
            () => accept(org, id),
            () => deleteOrganization(org),
          ];

          const responses = await raceAgainst(
            lockPartner(org.id),
            deletionFirst ? actions.reverse() : actions,
          );

          const statuses = responses.map(({ status }) => status);
          expect(deletionFirst ? statuses.reverse() : statuses).toEqual(
            expected,
          );
          expect(await projectStages([id])).toEqual([stage]);
          expect(await stageOf(demandId)).toBe(demandStage);
          expect(
            (await send('get', `/projects/${id}`, professor)).body,
          ).toMatchObject({ id, organizationDeparted: true });
        },
      );

      it.each([
        ['desistência primeiro', false],
        ['organização primeiro', true],
      ])('desistência simultânea, %s', async (_, organizationFirst) => {
        const org = await createOrganization();
        const professor = await createProfessor();
        const course = await createCourse(professor.id);
        const project = await createProject(org.id, course, {
          registered: false,
        });
        const actions = [
          () => withdraw(professor, project.id),
          () => deleteOrganization(org),
        ];

        const responses = await raceAgainst(
          lockPartner(org.id),
          organizationFirst ? actions.reverse() : actions,
        );

        expect(responses.every(({ status }) => status < 300)).toBe(true);
        expect(await projectStages([project.id])).toEqual([DESISTIDA]);
        expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.RASCUNHO);
      });
    });

    it('recusa com 404 a edição que chegou durante a exclusão', async () => {
      const org = await createOrganization();

      const [deletion, edition] = await raceAgainst(
        ['SELECT 1 FROM partners WHERE id = $1 FOR UPDATE', [org.id]],
        [
          () => deleteOrganization(org),
          () =>
            send('patch', '/org-portal/account', org, {
              name: 'Olga de Volta',
              phone: '8177',
            }),
        ],
      );

      expect([deletion.status, edition.status]).toEqual([204, 404]);
      expect(
        await db.partner.findUnique({ where: { id: org.id } }),
      ).toMatchObject({
        focalName: 'Representante que saiu da plataforma',
        phone: null,
      });
    });

    it('não publica a demanda enviada durante a exclusão', async () => {
      const org = await createOrganization(3);
      const draft = {
        title: 'Tarde demais',
        problem: 'p',
        description: 'd',
        affectedPublic: 'a',
        expectedOutcome: 'e',
        skills: [],
        constraints: [],
        meetingCadence: 'm',
        offers: ['o'],
        references: [],
      };

      const [deletion, submission] = await raceAgainst(
        ['SELECT 1 FROM partners WHERE id = $1 FOR UPDATE', [org.id]],
        [
          () => deleteOrganization(org),
          () =>
            send('post', '/org-portal/demands/submit', org, {
              draft,
              consent: true,
            }),
        ],
      );

      expect([deletion.status, submission.status]).toEqual([204, 404]);
      expect(await db.demand.count({ where: { partnerId: org.id } })).toBe(0);
    });
  });

  it('mostra à organização o co-docente quando o responsável pela proposta sai', async () => {
    const org = await createOrganization();
    const owner = await createProfessor();
    const coTeacher = await createProfessor('Bento Lumiar');
    const courseId = await createCourse(owner.id, [coTeacher.id]);
    const demandId = await createDemand(org.id, {
      stage: EtapaSubmissao.PUBLICADA,
    });
    expect((await propose(owner, demandId, courseId)).status).toBe(201);

    expect((await deleteProfessor(owner)).status).toBe(204);

    const detail = await send('get', `/org-portal/demands/${demandId}`, org);
    expect(detail.body).toMatchObject({
      proposals: [{ teacherName: 'Bento Lumiar' }],
    });
  });

  describe('entrega por confirmar quando alguém sai', () => {
    const confirm = (account: Account, id: number) =>
      send('post', `/org-portal/projects/${id}/confirm-delivery`, account, {
        comment: 'Recebido',
      });

    async function closedProject() {
      const org = await createOrganization();
      const professor = await createProfessor();
      const courseId = await createCourse(professor.id);
      const { id } = await createProject(org.id, courseId, {
        registered: true,
        doneSteps: STEPS.length,
      });
      return { org, professor, id };
    }

    const commentOf = async (id: number) =>
      (await db.project.findUniqueOrThrow({ where: { id } })).deliveryComment;

    it('deixa a organização confirmar depois que o docente sai', async () => {
      const { org, professor, id } = await closedProject();

      expect((await deleteProfessor(professor)).status).toBe(204);

      expect((await confirm(org, id)).status).toBe(200);
      expect(await commentOf(id)).toBe('Recebido');
    });

    it('fica sem confirmação quando a organização sai antes', async () => {
      const { org, professor, id } = await closedProject();

      expect((await deleteOrganization(org)).status).toBe(204);

      expect((await confirm(org, id)).status).toBe(401);
      const seen = await send('get', `/projects/${id}`, professor);
      expect(seen.body).toMatchObject({ organizationDeparted: true });
      expect(seen.body).not.toHaveProperty('deliveryConfirmedAt');
    });

    it('grava ou recusa a confirmação que disputa com a exclusão da organização', async () => {
      for (const confirmFirst of [true, false]) {
        const { org, id } = await closedProject();
        const confirming = () => confirm(org, id);
        const remove = () => deleteOrganization(org);

        const responses = await raceAgainst(
          lockPartner(org.id),
          confirmFirst ? [confirming, remove] : [remove, confirming],
        );

        expect(responses.map(({ status }) => status)).toEqual(
          confirmFirst ? [200, 204] : [204, 404],
        );
        expect(await commentOf(id)).toBe(confirmFirst ? 'Recebido' : null);
      }
    });

    it('confirma a entrega que disputa com a exclusão do docente', async () => {
      for (const confirmFirst of [true, false]) {
        const { org, professor, id } = await closedProject();
        const confirming = () => confirm(org, id);
        const remove = () => deleteProfessor(professor);

        const responses = await raceAgainst(
          lockPartner(org.id),
          confirmFirst ? [confirming, remove] : [remove, confirming],
        );

        expect(responses.map(({ status }) => status)).toEqual(
          confirmFirst ? [200, 204] : [204, 200],
        );
        expect(await commentOf(id)).toBe('Recebido');
      }
    });
  });

  describe('painel da proposta quando alguém sai', () => {
    const teacherPanel = (id: number) => `/projects/${id}/panel`;
    const organizationPanel = (id: number) =>
      `/org-portal/projects/${id}/panel`;
    const askAdjustment = (account: Account, id: number) =>
      send('post', `${organizationPanel(id)}/requests`, account, {
        text: 'Ajuste pedido',
      });
    const editScope = (path: string, account: Account) =>
      send('patch', path, account, { version: 1, scope: 'Combinado' });

    async function openPanel(
      options: { registered?: boolean; coTeacher?: boolean } = {},
    ) {
      const org = await createOrganization();
      const professor = await createProfessor();
      const coTeachers = options.coTeacher ? [await createProfessor()] : [];
      const courseId = await createCourse(
        professor.id,
        coTeachers.map(({ id }) => id),
      );
      const { id } = await createProject(org.id, courseId, {
        registered: false,
      });
      expect((await editScope(teacherPanel(id), professor)).status).toBe(200);
      expect((await askAdjustment(org, id)).status).toBe(201);
      if (options.registered) {
        expect((await register(professor, id)).status).toBe(200);
      }
      return { org, professor, id };
    }

    const panelRecords = async (projectId: number) => ({
      requests: await db.panelRequest.count({ where: { projectId } }),
      changes: await db.panelChange.count({ where: { projectId } }),
      scope: (await db.project.findUniqueOrThrow({ where: { id: projectId } }))
        .scope,
    });
    const KEPT = { requests: 1, changes: 1, scope: 'Combinado' };

    it('fecha o painel e guarda os pedidos da organização quando o único docente sai', async () => {
      const { org, professor, id } = await openPanel();

      expect((await deleteProfessor(professor)).status).toBe(204);

      expect(await panelRecords(id)).toEqual(KEPT);
      const panel = await send('get', organizationPanel(id), org);
      expect(panel.status).toBe(404);
    });

    it('mantém o painel do registrado, com os pedidos, quando o docente sai', async () => {
      const { org, professor, id } = await openPanel({ registered: true });

      expect((await deleteProfessor(professor)).status).toBe(204);

      const panel = await send('get', organizationPanel(id), org);
      expect(panel.body).toMatchObject({
        editable: false,
        scope: 'Combinado',
        requests: [{ text: 'Ajuste pedido' }],
        history: [{ side: 'teacher', field: 'scope' }],
      });
    });

    it('mantém os pedidos quando fica um co-docente na turma', async () => {
      const { professor, id } = await openPanel({ coTeacher: true });

      expect((await deleteProfessor(professor)).status).toBe(204);

      expect(await panelRecords(id)).toEqual(KEPT);
    });

    it.each([false, true])(
      'apaga os pedidos de quem excluiu a organização (registrado: %s)',
      async (registered) => {
        const { org, professor, id } = await openPanel({ registered });

        expect((await deleteOrganization(org)).status).toBe(204);

        const panel = await send('get', teacherPanel(id), professor);
        expect(panel.body).toMatchObject({
          editable: !registered,
          scope: 'Combinado',
          requests: [],
          history: [{ side: 'teacher', field: 'scope' }],
        });
      },
    );

    it('grava ou recusa a edição que disputa com a exclusão, na ordem de chegada', async () => {
      const run = async (
        deleting: 'organization' | 'teacher',
        editFirst: boolean,
      ) => {
        const org = await createOrganization();
        const professor = await createProfessor();
        const courseId = await createCourse(professor.id);
        const { id } = await createProject(org.id, courseId, {
          registered: false,
        });
        // Edita quem fica.
        const edit = () =>
          deleting === 'organization'
            ? editScope(teacherPanel(id), professor)
            : editScope(organizationPanel(id), org);
        const remove = () =>
          deleting === 'organization'
            ? deleteOrganization(org)
            : deleteProfessor(professor);
        const requests = editFirst ? [edit, remove] : [remove, edit];
        const responses = await raceAgainst(lockPartner(org.id), requests);
        return responses.map(({ status }) => status);
      };

      // O docente segue no projeto quando a organização sai.
      expect(await run('organization', false)).toEqual([204, 200]);
      expect(await run('organization', true)).toEqual([200, 204]);
      // Sem docente, a proposta é encerrada e o painel deixa de existir.
      expect(await run('teacher', false)).toEqual([204, 404]);
      expect(await run('teacher', true)).toEqual([200, 204]);
    });

    it('não deixa pedido de quem está excluindo a conta', async () => {
      for (const requestFirst of [true, false]) {
        const { org, id } = await openPanel();
        const ask = () => askAdjustment(org, id);
        const remove = () => deleteOrganization(org);

        const responses = await raceAgainst(
          lockPartner(org.id),
          requestFirst ? [ask, remove] : [remove, ask],
        );

        expect(responses.map(({ status }) => status)).toEqual(
          requestFirst ? [201, 204] : [204, 404],
        );
        expect((await panelRecords(id)).requests).toBe(0);
      }
    });
  });

  it('responde 422 ao concluir a etapa de um projeto que acabou de ser encerrado', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const course = await createCourse(professor.id);
    const project = await createProject(org.id, course, { registered: false });

    const responses = await raceAgainst(lockPartner(org.id), [
      () => withdraw(professor, project.id),
      () => register(professor, project.id),
    ]);

    expect(responses.map(({ status }) => status)).toEqual([204, 422]);
  });

  describe('sem travar um pedido no outro', () => {
    it('organização e docente com aviso e indicação saem juntos', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const demandId = await createDemand(org.id);
      await db.demandWatcher.create({
        data: { demandId, professorId: professor.id },
      });
      await db.demandInvitation.create({
        data: {
          demandId,
          professorId: professor.id,
          fromName: 'Olga Focalina',
          message: 'm',
        },
      });

      const responses = await raceAgainst(
        [
          'SELECT 1 FROM demand_watchers WHERE "demandId" = $1 FOR UPDATE',
          [demandId],
        ],
        [() => deleteOrganization(org), () => deleteProfessor(professor)],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 204]);
    });

    it('organização sai com uma desistência e uma proposta na mesma turma', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const coTeacher = await createProfessor();
      const courseId = await createCourse(professor.id, [coTeacher.id]);
      const project = await createProject(org.id, courseId, {
        registered: false,
      });
      const demandId = await createDemand(org.id);

      const responses = await raceAgainst(lockPartner(org.id), [
        () => deleteOrganization(org),
        () => withdraw(professor, project.id),
        () => propose(coTeacher, demandId, courseId),
      ]);

      expect(responses.map(({ status }) => status)).toEqual([204, 204, 404]);
    });
  });

  it('dá à organização o contato do colega quando o responsável já saiu', async () => {
    const org = await createOrganization();
    const owner = await createProfessor();
    const coTeacher = await createProfessor();
    const courseId = await createCourse(owner.id, [coTeacher.id]);
    const project = await createProject(org.id, courseId, {
      registered: false,
    });

    expect((await deleteProfessor(owner)).status).toBe(204);

    const response = await send(
      'get',
      `/org-portal/projects/${project.id}`,
      org,
    );
    expect(response.body).toMatchObject({
      professor: { email: coTeacher.email },
      coTeachers: [],
    });
  });

  it('não desiste de um projeto registrado no SIGAA no mesmo instante', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const course = await createCourse(professor.id);
    const project = await createProject(org.id, course, { registered: false });

    const responses = await raceAgainst(lockPartner(org.id), [
      () => register(professor, project.id),
      () => withdraw(professor, project.id),
    ]);

    expect(responses.map(({ status }) => status)).toEqual([200, 422]);
    expect(await projectStages([project.id])).toEqual([REGISTRADA]);
  });
});
