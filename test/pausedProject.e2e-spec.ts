import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import {
  EstagioProjeto,
  EtapaProjeto,
  EtapaSubmissao,
  PapelUsuario,
  TipoParceiro,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { Role } from './../src/common/enums/role.enum';
import { PrismaService } from './../src/database/prisma.service';
import { raceAgainst } from './support/raceAgainst';

const SEMESTER = `e2e-${randomUUID()}`;
const STEPS = Object.values(EtapaProjeto);
const PAUSED = 'Este projeto está pausado e não pode ser alterado.';

interface Account {
  id: number;
  userId: number;
  email: string;
  token: string;
}

describe('Projeto pausado não aceita mudança (Postgres real)', () => {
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
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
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

  async function createProfessor(): Promise<Account> {
    const email = `${randomUUID()}@ufpe.br`;
    const user = await db.user.create({
      data: {
        email,
        passwordHash: 'x',
        role: PapelUsuario.DOCENTE,
        professor: {
          create: {
            signupStatus: 'APROVADO',
            name: 'Aurora Zebral',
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
      token: tokenOf(user.id, email, Role.ORGANIZATION),
    };
  }

  async function createCourse(professorId: number): Promise<number> {
    const { id } = await db.course.create({
      data: {
        professorId,
        name: 'Turma',
        code: randomUUID(),
        semester: SEMESTER,
        enrolledStudents: 30,
      },
    });
    return id;
  }

  /** Projeto registrado no SIGAA, com três etapas feitas e um pedido de ajuste. */
  async function createRegisteredProject(
    org: Account,
    professor: Account,
  ): Promise<{ id: number; requestId: number }> {
    const { id: demandId } = await db.demand.create({
      data: {
        partnerId: org.id,
        title: 'Demanda',
        problem: 'p',
        description: 'd',
        affectedAudience: 'a',
        stage: EtapaSubmissao.PUBLICADA,
      },
    });
    const project = await db.project.create({
      data: {
        demandId,
        courseId: await createCourse(professor.id),
        title: 'Projeto',
        stage: EstagioProjeto.REGISTRADA,
        message: 'mensagem',
        scope: 'Escopo original',
        agreedDeliverable: 'Entrega original',
        sigaaCode: 'S1',
        proposalSections: { create: { title: 't', text: 'x', order: 1 } },
        milestones: {
          create: STEPS.map((step, index) => ({
            step,
            dueAt: new Date(),
            doneAt: index < 3 ? new Date() : null,
          })),
        },
        panelRequests: { create: { text: 'Pedido original' } },
      },
      include: { panelRequests: true },
    });
    return { id: project.id, requestId: project.panelRequests[0].id };
  }

  const pause = (id: number) =>
    db.project.update({ where: { id }, data: { pausedAt: new Date() } });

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

  const snapshot = (id: number) =>
    db.project.findUniqueOrThrow({
      where: { id },
      include: {
        milestones: { orderBy: { id: 'asc' } },
        panelRequests: { orderBy: { id: 'asc' } },
        proposalSections: { orderBy: { id: 'asc' } },
      },
    });

  const docenteChanges = (
    id: number,
    requestId: number,
    professor: Account,
  ): [string, string, Account, object][] => [
    [
      'patch',
      `/projects/${id}/plan`,
      professor,
      { sections: [{ order: 1, text: 'Texto novo' }] },
    ],
    ['patch', `/projects/${id}/teams`, professor, { teams: 2 }],
    ['patch', `/projects/${id}/milestones/midterm`, professor, { note: 'n' }],
    ['delete', `/projects/${id}/withdraw`, professor, { reason: 'motivo' }],
    [
      'patch',
      `/projects/${id}/panel`,
      professor,
      { version: 1, scope: 'Escopo novo' },
    ],
    ['post', `/projects/${id}/panel/requests/${requestId}/resolve`, professor],
  ];

  const organizationChanges = (
    id: number,
    org: Account,
  ): [string, string, Account, object][] => [
    [
      'patch',
      `/org-portal/projects/${id}/panel`,
      org,
      { version: 1, scope: 'Escopo novo' },
    ],
    [
      'post',
      `/org-portal/projects/${id}/panel/requests`,
      org,
      { text: 'Ajuste novo' },
    ],
    ['post', `/org-portal/projects/${id}/withdraw`, org, { reason: 'motivo' }],
    [
      'post',
      `/org-portal/projects/${id}/confirm-delivery`,
      org,
      { comment: 'ok' },
    ],
  ];

  it('docente: cada rota que altera responde 422 e nada muda no banco', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const { id, requestId } = await createRegisteredProject(org, professor);
    await pause(id);
    const before = await snapshot(id);

    for (const [method, path, account, body] of docenteChanges(
      id,
      requestId,
      professor,
    )) {
      const response = await send(method, path, account, body);

      expect({ path, status: response.status }).toEqual({
        path,
        status: 422,
      });
      expect(response.body).toMatchObject({ message: PAUSED });
    }
    expect(await snapshot(id)).toEqual(before);
  });

  it('organização: cada rota que altera responde 422 e nada muda no banco', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const { id } = await createRegisteredProject(org, professor);
    await pause(id);
    const before = await snapshot(id);

    for (const [method, path, account, body] of organizationChanges(id, org)) {
      const response = await send(method, path, account, body);

      expect({ path, status: response.status }).toEqual({
        path,
        status: 422,
      });
      expect(response.body).toMatchObject({ message: PAUSED });
    }
    expect(await snapshot(id)).toEqual(before);
  });

  it('leitura continua funcionando nos dois lados', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const { id } = await createRegisteredProject(org, professor);
    await pause(id);

    const reads = [
      [`/projects/${id}`, professor],
      [`/projects/${id}/panel`, professor],
      [`/org-portal/projects/${id}`, org],
      [`/org-portal/projects/${id}/panel`, org],
    ] as const;
    for (const [path, account] of reads) {
      const response = await send('get', path, account);

      expect({ path, status: response.status }).toEqual({
        path,
        status: 200,
      });
    }
    expect(
      (await send('get', `/projects/${id}`, professor)).body,
    ).toMatchObject({ pausedAt: expect.any(String) as string });
  });

  it('sair da plataforma continua funcionando no projeto pausado', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const { id } = await createRegisteredProject(org, professor);
    await pause(id);

    expect((await deleteProfessor(professor)).status).toBe(204);
    expect((await deleteOrganization(org)).status).toBe(204);
    expect(await db.project.findUniqueOrThrow({ where: { id } })).toMatchObject(
      {
        stage: EstagioProjeto.REGISTRADA,
        pausedAt: expect.any(Date) as Date,
      } satisfies Prisma.ProjectWhereInput,
    );
  });

  it('o docente sai e o projeto pausa: a organização não consegue mais mudar', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const { id, requestId } = await createRegisteredProject(org, professor);

    expect((await deleteProfessor(professor)).status).toBe(204);

    expect((await snapshot(id)).pausedAt).toBeInstanceOf(Date);
    const response = await send(
      'patch',
      `/org-portal/projects/${id}/panel`,
      org,
      { version: 1, scope: 'Escopo novo' },
    );
    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ message: PAUSED });
    expect(
      (await snapshot(id)).panelRequests.find((r) => r.id === requestId),
    ).toMatchObject({ resolvedAt: null });
  });

  it('pedido que espera a trava depois da pausa responde 422 em vez de gravar', async () => {
    const org = await createOrganization();
    const professor = await createProfessor();
    const { id } = await createRegisteredProject(org, professor);

    const [deleted, refused] = await raceAgainst(
      'SELECT 1 FROM partners WHERE id = $1 FOR UPDATE',
      [org.id],
      [
        () => deleteProfessor(professor),
        () =>
          send('post', `/org-portal/projects/${id}/panel/requests`, org, {
            text: 'Ajuste novo',
          }),
      ],
    );

    expect(deleted.status).toBe(204);
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ message: PAUSED });
    expect((await snapshot(id)).panelRequests.map(({ text }) => text)).toEqual([
      'Pedido original',
    ]);
  });
});
