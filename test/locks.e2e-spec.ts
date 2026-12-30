import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaSubmissao,
  PapelUsuario,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { DELETED_EMAIL_DOMAIN } from './../src/common/utils/deletedAccount';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import {
  COUNTING_PROJECT,
  slotsLeft,
  PARTNER_LOAD,
} from './../src/modules/projects/projects.rules';

/** Carga maior: LOAD_SECONDS=60 npm run test:e2e -- locks */
const SECONDS = Number(process.env.LOAD_SECONDS ?? 5);
const EXTRA_SECONDS = 30;
const WORKERS = 16;
const TEACHERS = 8;
const ORGANIZATIONS = 4;
const SEMESTER = `e2e-${randomUUID()}`;
const { ENVIADA, EM_NEGOCIACAO, REGISTRADA } = EstagioProjeto;

interface Account {
  id: number;
  userId: number;
  email: string;
  token: string;
}

const pick = <T>(items: T[]): T =>
  items[Math.floor(Math.random() * items.length)];

describe('Travas sob carga aleatória (Postgres real)', () => {
  let app: INestApplication<App>;
  let db: PrismaService;
  let jwt: JwtService;
  const teachers: Account[] = [];
  const organizations: Account[] = [];
  const userIds: number[] = [];
  const partnerIds: number[] = [];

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

  async function addTeacher() {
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
    const { id } = user.professor!;
    const colleague = teachers.length > 0 ? pick(teachers) : undefined;
    for (const shared of [false, true]) {
      const { id: courseId } = await db.course.create({
        data: {
          professorId: id,
          name: 'Turma',
          code: randomUUID(),
          semester: SEMESTER,
          enrolledStudents: 30,
        },
      });
      if (shared && colleague) {
        // O colega pode ter acabado de sair.
        await db.courseProfessor
          .create({ data: { courseId, professorId: colleague.id } })
          .catch(() => undefined);
      }
    }
    const claims = { sub: String(user.id), email, role: Role.PROFESSOR };
    teachers.push({ id, userId: user.id, email, token: jwt.sign(claims) });
  }

  async function addOrganization() {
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
            classLimit: pick([null, 1, 2, 4]),
            demands: {
              create: [1, 2, 3].map(() => ({
                title: 'Demanda',
                problem: 'p',
                description: 'd',
                affectedAudience: 'a',
              })),
            },
          },
        },
      },
      include: { partner: true },
    });
    userIds.push(user.id);
    const { id } = user.partner!;
    partnerIds.push(id);
    const claims = { sub: String(user.id), email, role: Role.ORGANIZATION };
    organizations.push({ id, userId: user.id, email, token: jwt.sign(claims) });
  }

  const send = (
    method: 'post' | 'patch' | 'delete',
    path: string,
    account: Account,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](path)
      .auth(account.token, { type: 'bearer' })
      .send(body)
      .then((response) => response);

  const projectAt = async (
    stages: EstagioProjeto[],
    where: { teacher?: Account; organization?: Account },
  ) => {
    const { teacher, organization } = where;
    const rows = await db.project.findMany({
      where: {
        stage: { in: stages },
        ...(organization && { demand: { partnerId: organization.id } }),
        ...(teacher && {
          course: {
            OR: [
              { professorId: teacher.id },
              { coTeachers: { some: { professorId: teacher.id } } },
            ],
          },
        }),
      },
      select: { id: true },
    });
    return pick(rows)?.id;
  };

  /** Some da lista antes de sair, para os outros não insistirem nela. */
  async function leave(accounts: Account[], path: string, add: () => unknown) {
    const account = pick(accounts);
    const response = await send('post', path, account, {
      typedEmail: account.email,
    });
    if (response.status === 204) {
      accounts.splice(accounts.indexOf(account), 1);
      await add();
    }
    return response;
  }

  type Action = () => Promise<request.Response | undefined>;
  const onProject =
    (
      stages: EstagioProjeto[],
      side: 'teacher' | 'organization',
      call: (account: Account, id: number) => Promise<request.Response>,
    ): Action =>
    async () => {
      const account = pick(side === 'teacher' ? teachers : organizations);
      const id = await projectAt(stages, { [side]: account });
      return id === undefined ? undefined : call(account, id);
    };

  const OPEN = [ENVIADA, EM_NEGOCIACAO];
  const ACTIONS: Record<string, { weight: number; run: Action }> = {
    propor: {
      weight: 8,
      run: async () => {
        const teacher = pick(teachers);
        const [course, demand] = await Promise.all([
          db.course.findMany({
            where: {
              OR: [
                { professorId: teacher.id },
                { coTeachers: { some: { professorId: teacher.id } } },
              ],
            },
            select: { id: true },
          }),
          db.demand.findMany({
            where: { partnerId: pick(organizations).id },
            select: { id: true },
          }),
        ]);
        if (course.length === 0) return undefined;
        return send('post', '/projects/proposals', teacher, {
          courseId: pick(course).id,
          demandId: pick(demand).id,
          message: `de ${teacher.id}`,
        });
      },
    },
    aceitar: {
      weight: 6,
      run: onProject([ENVIADA], 'organization', (account, id) =>
        send('post', `/org-portal/proposals/${id}/accept`, account),
      ),
    },
    recusar: {
      weight: 1,
      run: onProject([ENVIADA], 'organization', (account, id) =>
        send('post', `/org-portal/proposals/${id}/refuse`, account),
      ),
    },
    'docente desiste': {
      weight: 2,
      run: onProject(OPEN, 'teacher', (account, id) =>
        send('delete', `/projects/${id}/withdraw`, account, {
          reason: `de ${account.id}`,
        }),
      ),
    },
    'organização desiste': {
      weight: 1,
      run: onProject([EM_NEGOCIACAO], 'organization', (account, id) =>
        send('post', `/org-portal/projects/${id}/withdraw`, account),
      ),
    },
    etapa: {
      weight: 8,
      run: onProject([EM_NEGOCIACAO], 'teacher', async (account, id) => {
        const next = await db.projectMilestone.findFirst({
          where: { projectId: id, doneAt: null },
          orderBy: { id: 'asc' },
        });
        const step = { PLANO: 'plan', KICKOFF: 'kickoff' }[
          next?.step as string
        ];
        return send(
          'patch',
          `/projects/${id}/milestones/${step ?? 'sigaa'}`,
          account,
          { sigaaCode: 'PJ-1' },
        );
      }),
    },
    'editar turma': {
      weight: 1,
      run: async () => {
        const teacher = pick(teachers);
        const courses = await db.course.findMany({
          where: { professorId: teacher.id },
          select: { id: true },
        });
        if (courses.length === 0) return undefined;
        return send('patch', `/disciplines/${pick(courses).id}`, teacher, {
          skills: [pick(['React', 'SQL']), pick(['Node', 'Figma'])],
        });
      },
    },
    perguntar: {
      weight: 1,
      run: async () => {
        const demands = await db.demand.findMany({
          where: { partnerId: pick(organizations).id },
          select: { id: true },
        });
        const path = `/demands/${pick(demands).id}/questions`;
        return send('post', path, pick(teachers), { text: 'Como é hoje?' });
      },
    },
    'docente sai': {
      weight: 1.5,
      run: () => leave(teachers, '/account/me/delete', addTeacher),
    },
    'organização sai': {
      weight: 1,
      run: () =>
        leave(organizations, '/org-portal/account/delete', addOrganization),
    },
  };
  const DECK = Object.entries(ACTIONS).flatMap(([name, { weight }]) =>
    Array<string>(weight * 2).fill(name),
  );

  /** O que nunca pode sobrar no banco, com ou sem conta excluída no caminho. */
  async function findIncoherences(): Promise<string[]> {
    const problems: string[] = [];
    const own = { demand: { partnerId: { in: partnerIds } } };
    const left = { user: { email: { endsWith: DELETED_EMAIL_DOMAIN } } };
    const count = async (
      problem: string,
      where: NonNullable<Parameters<typeof db.project.count>[0]>['where'],
    ) => {
      const found = await db.project.count({ where: { AND: [own, where!] } });
      if (found > 0) problems.push(`${found} ${problem}`);
    };

    await count('propostas esperando organização que saiu', {
      stage: ENVIADA,
      demand: { partner: { accountDeletedAt: { not: null } } },
    });
    await count('projetos abertos em turma sem docente', {
      stage: { in: OPEN },
      course: { coTeachers: { none: {} }, professor: left },
    });
    await count('textos de docente que saiu', {
      OR: [
        { message: { not: null }, messageAuthor: left },
        { endReason: { not: null }, endReasonAuthor: left },
        { message: { not: null }, messageAuthorId: null },
        { endReason: { not: null }, endReasonAuthorId: null },
      ],
    });
    await count('registrados sem etapa do SIGAA', {
      stage: REGISTRADA,
      milestones: { none: { step: 'SIGAA', doneAt: { not: null } } },
    });

    const hidden = await db.demand.count({
      where: {
        partnerId: { in: partnerIds },
        stage: EtapaSubmissao.PUBLICADA,
        partner: { accountDeletedAt: { not: null } },
        projects: { none: COUNTING_PROJECT },
      },
    });
    if (hidden > 0) problems.push(`${hidden} demandas de quem saiu no ar`);

    const partners = await db.partner.findMany({
      where: { id: { in: partnerIds } },
      select: PARTNER_LOAD,
    });
    for (const partner of partners) {
      const perDemand = partner.demands.map((d) => d._count.projects);
      const taken = perDemand.reduce((total, n) => total + n, 0);
      const over =
        slotsLeft(partner) === undefined
          ? perDemand.some((n) => n > 1)
          : taken > partner.classLimit!;
      if (over) problems.push(`limite ${partner.classLimit}: ${taken} turmas`);
    }
    return problems;
  }

  const countDeadlocks = async () => {
    // As estatísticas de cada conexão chegam com até um segundo de atraso.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const [{ deadlocks }] = await db.$queryRaw<{ deadlocks: number }[]>`
      SELECT deadlocks::int FROM pg_stat_database
      WHERE datname = current_database()`;
    return deadlocks;
  };

  it(
    `${WORKERS} pedidos por vez durante ${SECONDS}s, sem deadlock nem estado incoerente`,
    async () => {
      for (let i = 0; i < TEACHERS; i += 1) await addTeacher();
      for (let i = 0; i < ORGANIZATIONS; i += 1) await addOrganization();
      const before = await countDeadlocks();
      const tally: Record<string, Record<number, number>> = {};
      const failures: unknown[] = [];

      const missing = () =>
        Object.keys(ACTIONS).filter(
          (name) =>
            !Object.keys(tally[name] ?? {}).some(
              (status) => Number(status) < 300,
            ),
        );
      const until = Date.now() + SECONDS * 1000;
      // Em máquina ocupada, o sorteio pode não chegar a toda ação no tempo.
      const limit = until + EXTRA_SECONDS * 1000;
      const work = async () => {
        while (
          Date.now() < until ||
          (missing().length > 0 && Date.now() < limit)
        ) {
          const name = pick(DECK);
          const response = await ACTIONS[name].run();
          if (!response) continue;
          const { status } = response;
          (tally[name] ??= {})[status] = (tally[name][status] ?? 0) + 1;
          if (status >= 500) failures.push([name, response.body]);
        }
      };
      await Promise.all(Array.from({ length: WORKERS }, work));

      if (process.env.LOAD_SECONDS) console.table(tally);
      expect(failures).toEqual([]);
      expect((await countDeadlocks()) - before).toBe(0);
      expect(await findIncoherences()).toEqual([]);
      expect(missing()).toEqual([]);
    },
    (SECONDS + EXTRA_SECONDS + 60) * 1000,
  );
});
