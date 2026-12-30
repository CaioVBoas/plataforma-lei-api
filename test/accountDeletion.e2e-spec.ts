import {
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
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
import { PrismaService } from './../src/database/prisma.service';
import { AccountService } from './../src/modules/account/account.service';

const SEMESTER = `e2e-${randomUUID()}`;
const STEPS = Object.values(EtapaProjeto);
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
    await app.init();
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

  const tokenOf = (userId: number, email: string) =>
    jwt.sign({ sub: String(userId), email, role: 'qualquer' });

  async function createProfessor(name = 'Aurora Zebral'): Promise<Account> {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.DOCENTE,
        professor: { create: { name, phone: '8191', photo: 'data:foto' } },
      },
      include: { professor: true },
    });
    userIds.push(user.id);
    return {
      id: user.professor!.id,
      userId: user.id,
      email,
      token: tokenOf(user.id, email),
    };
  }

  async function createOrganization(): Promise<Account> {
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
      token: tokenOf(user.id, email),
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
    options: { registered: boolean; doneSteps?: number; demandId?: number },
  ): Promise<{ id: number; demandId: number }> {
    const demandId = options.demandId ?? (await createDemand(partnerId));
    const doneSteps = options.doneSteps ?? (options.registered ? 3 : 2);
    const { id } = await db.project.create({
      data: {
        demandId,
        courseId,
        title: 'Projeto',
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

  const remainingProjects = async (ids: number[]) => {
    const rows = await db.project.findMany({ where: { id: { in: ids } } });
    return rows.map((row) => row.id).sort((a, b) => a - b);
  };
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

      expect(await remainingProjects([...kept, alonePre.id])).toEqual(kept);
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
        where: { projectId: { in: kept }, note: { not: null } },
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

      expect(await remainingProjects([project.id])).toEqual([project.id]);
    });

    it('guarda o projeto registrado no SIGAA durante a exclusão', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const course = await createCourse(professor.id);
      const project = await createProject(org.id, course, {
        registered: false,
      });

      const [response] = await raceAgainst(
        [
          `UPDATE project_milestones SET "doneAt" = now() WHERE "projectId" = $1 AND step = 'SIGAA'`,
          [project.id],
        ],
        [() => deleteProfessor(professor)],
      );

      expect(response.status).toBe(204);
      expect(await remainingProjects([project.id])).toEqual([project.id]);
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
      expect(await remainingProjects([project.id])).toEqual([]);
      expect(await inMenu(reader, project.demandId)).toBe(true);
    });

    it('conclui a exclusão com uma adoção em andamento na turma', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const course = await createCourse(professor.id);
      const demandId = await createDemand(org.id);

      const [response] = await raceAgainst(
        [
          `INSERT INTO projects ("demandId", "courseId", title, "updatedAt") VALUES ($1, $2, 'x', now())`,
          [demandId, course],
        ],
        [() => deleteProfessor(professor)],
      );

      expect(response.status).toBe(204);
      expect(await db.project.count({ where: { demandId } })).toBe(0);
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

      const responses = await raceAgainst(
        [
          `SELECT 1 FROM project_milestones WHERE "projectId" = $1 FOR UPDATE`,
          [project.id],
        ],
        [
          () => deleteProfessor(professor),
          () =>
            send(
              'patch',
              `/projects/${project.id}/milestones/midterm`,
              professor,
              { note: 'tarde demais' },
            ),
        ],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 404]);
      expect(
        await db.projectMilestone.count({
          where: { projectId: project.id, note: { not: null } },
        }),
      ).toBe(0);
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
        await remainingProjects([project.id, spared.id, elsewhere.id]),
      ).toEqual([elsewhere.id]);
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

      const path = `/projects/${dropped.id}/withdraw`;
      expect((await send('delete', path, professor)).status).toBe(204);

      expect(await remainingProjects([dropped.id, other.id])).toEqual([
        other.id,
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

        const path = `/projects/${open.id}/withdraw`;
        expect((await send('delete', path, professor)).status).toBe(204);
        expect(await stageOf(resumed.demandId)).toBe(EtapaSubmissao.RASCUNHO);
        expect(await remainingProjects([finished.id, resumed.id])).toEqual([
          finished.id,
          resumed.id,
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
          [
            'SELECT 1 FROM demands WHERE id = $1 FOR UPDATE',
            [project.demandId],
          ],
          organizationFirst ? actions.reverse() : actions,
        );

        expect(responses.every(({ status }) => status < 300)).toBe(true);
        expect(await stageOf(project.demandId)).toBe(EtapaSubmissao.RASCUNHO);
      });
    });

    describe('com um docente agindo no mesmo instante', () => {
      const lockDemand = (id: number): [string, unknown[]] => [
        'SELECT 1 FROM demands WHERE id = $1 FOR UPDATE',
        [id],
      ];

      const adoptionScenario = async () => {
        const org = await createOrganization();
        const professor = await createProfessor();
        const courseId = await createCourse(professor.id);
        const demandId = await createDemand(org.id);
        const adopt = () =>
          send('post', '/projects/adopt', professor, { demandId, courseId });
        return { org, demandId, adopt };
      };

      it('organização primeiro: a adoção recebe 404 e a demanda sai', async () => {
        const { org, demandId, adopt } = await adoptionScenario();

        const [deletion, adoption] = await raceAgainst(lockDemand(demandId), [
          () => deleteOrganization(org),
          adopt,
        ]);

        expect([deletion.status, adoption.status]).toEqual([204, 404]);
        expect(await db.project.count({ where: { demandId } })).toBe(0);
        expect(await stageOf(demandId)).toBe(EtapaSubmissao.RASCUNHO);
      });

      it('docente primeiro: o projeto é criado e fica com a turma', async () => {
        const { org, demandId, adopt } = await adoptionScenario();

        const [adoption, deletion] = await raceAgainst(lockDemand(demandId), [
          adopt,
          () => deleteOrganization(org),
        ]);

        expect([adoption.status, deletion.status]).toEqual([201, 204]);
        expect(await db.project.count({ where: { demandId } })).toBe(1);
        expect(await stageOf(demandId)).toBe(EtapaSubmissao.PUBLICADA);
      });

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
          () => send('delete', `/projects/${project.id}/withdraw`, professor),
          () => deleteOrganization(org),
        ];

        const responses = await raceAgainst(
          lockDemand(project.demandId),
          organizationFirst ? actions.reverse() : actions,
        );

        expect(responses.every(({ status }) => status < 300)).toBe(true);
        expect(await remainingProjects([project.id])).toEqual([]);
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
      const org = await createOrganization();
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
          () => send('post', '/org-portal/demands/submit', org, { draft }),
        ],
      );

      expect([deletion.status, submission.status]).toEqual([204, 404]);
      expect(await db.demand.count({ where: { partnerId: org.id } })).toBe(0);
    });
  });

  it('responde 404 ao concluir a etapa de um projeto que acabou de ser apagado', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const course = await createCourse(professor.id);
    const project = await createProject(org.id, course, { registered: false });

    const responses = await raceAgainst(
      ['SELECT 1 FROM demands WHERE id = $1 FOR UPDATE', [project.demandId]],
      [
        () => send('delete', `/projects/${project.id}/withdraw`, professor),
        () =>
          send('patch', `/projects/${project.id}/milestones/sigaa`, professor, {
            sigaaCode: 'S1',
          }),
      ],
    );

    expect(responses.map(({ status }) => status)).toEqual([204, 404]);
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

    it('organização sai com uma desistência e uma adoção na mesma turma', async () => {
      const org = await createOrganization();
      const professor = await createProfessor();
      const coTeacher = await createProfessor();
      const courseId = await createCourse(professor.id, [coTeacher.id]);
      const project = await createProject(org.id, courseId, {
        registered: false,
      });
      const demandId = await createDemand(org.id);

      const responses = await raceAgainst(
        ['SELECT 1 FROM demands WHERE id = $1 FOR UPDATE', [project.demandId]],
        [
          () => deleteOrganization(org),
          () => send('delete', `/projects/${project.id}/withdraw`, professor),
          () =>
            send('post', '/projects/adopt', coTeacher, { demandId, courseId }),
        ],
      );

      expect(responses.map(({ status }) => status)).toEqual([204, 204, 404]);
    });
  });

  it('não desiste de um projeto registrado no SIGAA no mesmo instante', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const course = await createCourse(professor.id);
    const project = await createProject(org.id, course, { registered: false });

    const [response] = await raceAgainst(
      [
        `UPDATE project_milestones SET "doneAt" = now() WHERE "projectId" = $1 AND step = 'SIGAA'`,
        [project.id],
      ],
      [() => send('delete', `/projects/${project.id}/withdraw`, professor)],
    );

    expect(response.status).toBe(422);
    expect(await remainingProjects([project.id])).toEqual([project.id]);
  });
});
