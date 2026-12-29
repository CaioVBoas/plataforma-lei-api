import 'dotenv/config';
import { PrismaClient, PapelUsuario, SituacaoCadastro, NivelCurso, TipoParceiro, ViabilidadeEscopo, EtapaSubmissao, EstagioProjeto, EtapaProjeto } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcryptjs';
import { toDay } from '../src/common/utils/recifeDay';
import { buildAcceptedProject } from '../src/modules/projects/projects.rules';

// Prisma 7 exige driver adapter, igual ao PrismaService da aplicação.
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main() {
  // Segunda barreira (a primeira é o docker-entrypoint.sh): o seed grava contas
  // com senha conhecida e nunca pode rodar contra o banco de produção.
  if (process.env.APP_ENV === 'production') {
    throw new Error('Seed bloqueado em produção (APP_ENV=production).');
  }

  console.log('Iniciando seed do banco de dados...');

  // 1. Calendário Acadêmico Oficial (2026.2)
  const calendarDates = {
    startsAt: new Date('2026-08-03T00:00:00Z'),
    endsAt: new Date('2026-12-18T00:00:00Z'),
    linkDeadline: new Date('2026-11-20T00:00:00Z'),
    midtermAt: new Date('2026-11-27T00:00:00Z'),
    finalAt: new Date('2026-12-11T00:00:00Z'),
    isCurrent: true,
  };
  const calendar = await prisma.academicCalendar.upsert({
    where: { semester: '2026.2' },
    update: calendarDates,
    create: {
      semester: '2026.2',
      ...calendarDates,
    },
  });
  console.log('Calendário acadêmico criado:', calendar.semester);

  // 2. Senha padrão criptografada
  const defaultPasswordHash = await bcrypt.hash('Senha123!', 10);

  // 3. Usuário Docente padrão (Paola Accioly)
  const teacherUser = await prisma.user.upsert({
    where: { email: 'paola.accioly@ufpe.br' },
    update: {},
    create: {
      email: 'paola.accioly@ufpe.br',
      passwordHash: defaultPasswordHash,
      role: PapelUsuario.DOCENTE,
      professor: {
        create: {
          name: 'Paola Accioly',
          department: 'Centro de Informática',
          phone: '(81) 99876-1234',
          tutorialSeen: false,
          signupStatus: SituacaoCadastro.APROVADO,
        },
      },
    },
    include: { professor: true },
  });
  console.log('Docente criado:', teacherUser.professor?.name);

  // 4. Usuário Parceiro padrão (Hospital das Clínicas)
  const partnerUser = await prisma.user.upsert({
    where: { email: 'renata.vasconcelos@exemplo.org.br' },
    update: {},
    create: {
      email: 'renata.vasconcelos@exemplo.org.br',
      passwordHash: defaultPasswordHash,
      role: PapelUsuario.PARCEIRO,
      partner: {
        create: {
          name: 'Hospital das Clínicas',
          type: TipoParceiro.ORGAO_PUBLICO,
          location: 'Cidade Universitária, Recife',
          about:
            'Hospital universitário federal ligado à UFPE e referência de alta complexidade em Pernambuco. A central de regulação recebe encaminhamentos de 42 municípios e distribui as vagas de consulta especializada.',
          audience: 'Pacientes do SUS encaminhados de todo o estado',
          site: 'hc.ufpe.br',
          meetingCadence: 'Reunião quinzenal de 1 hora, por vídeo',
          onSiteVisit: 'Recebe a turma no hospital, com agendamento de duas semanas',
          focalName: 'Renata Vasconcelos',
          focalRole: 'Coordenadora do núcleo de regulação',
          phone: '(81) 3878-1000',
          channel: 'E-mail institucional',
          tutorialSeen: false,
          classLimit: 3,
        },
      },
    },
    include: { partner: true },
  });
  console.log('Parceiro criado:', partnerUser.partner?.name);

  // Sem limite de turmas, como quem se cadastrou antes de o campo existir.
  await prisma.user.upsert({
    where: { email: 'marcos.lima@exemplo.org.br' },
    update: {},
    create: {
      email: 'marcos.lima@exemplo.org.br',
      passwordHash: defaultPasswordHash,
      role: PapelUsuario.PARCEIRO,
      partner: {
        create: {
          name: 'Associação Horta do Bairro',
          type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
          location: 'Várzea, Recife',
          focalName: 'Marcos Lima',
          focalRole: 'Coordenador',
        },
      },
    },
  });

  // 5. Competências Básicas
  const skillNames = [
    'React',
    'TypeScript',
    'Node.js',
    'Design de Software',
    'Engenharia de Requisitos',
    'Banco de Dados',
    'Testes de Software',
  ];

  const skillsByName = new Map<string, number>();
  for (const name of skillNames) {
    const skill = await prisma.skill.upsert({
      where: { name },
      update: {},
      create: { name },
    });
    skillsByName.set(name, skill.id);
  }
  console.log('Competências cadastradas:', skillNames.length);

  // 6. Disciplina lecionada por Paola no semestre 2026.2
  if (teacherUser.professor) {
    const course = await prisma.course.upsert({
      where: {
        professorId_code_semester: {
          professorId: teacherUser.professor.id,
          code: 'IF682',
          semester: '2026.2',
        },
      },
      update: {},
      create: {
        professorId: teacherUser.professor.id,
        name: 'Desenvolvimento de Software',
        code: 'IF682',
        semester: '2026.2',
        enrolledStudents: 35,
        teamSize: 5,
        expectedLevel: NivelCurso.INTERMEDIARIO,
      },
    });
    const courseSkillNames = [
      'React',
      'TypeScript',
      'Node.js',
      'Design de Software',
      'Engenharia de Requisitos',
    ];
    for (const skillName of courseSkillNames) {
      const skillId = skillsByName.get(skillName);
      if (skillId) {
        await prisma.courseSkill.upsert({
          where: { courseId_skillId: { courseId: course.id, skillId } },
          update: {},
          create: { courseId: course.id, skillId },
        });
      }
    }
    console.log('Disciplina criada:', course.name);
  }

  // 7. Demanda no Cardápio pelo Hospital das Clínicas
  if (partnerUser.partner) {
    const scopeNote =
      'Protótipo funcional de um painel de triagem e classificação de risco.';
    const demand = await prisma.demand.upsert({
      where: { id: 1 },
      update: { scopeNote },
      create: {
        partnerId: partnerUser.partner.id,
        title: 'Triagem de encaminhamentos no ambulatório',
        problem:
          'Os encaminhamentos chegam em papel ou PDF não estruturado, atrasando a classificação de risco e o agendamento de consultas especializadas.',
        description:
          'A equipe da central de regulação do HC precisa de um painel web simples para registrar, classificar por prioridade e direcionar os encaminhamentos médicos para os ambulatórios correspondentes.',
        affectedAudience: 'Equipe de regulação ambulatorial e pacientes do SUS aguardando consultas.',
        expectedOutcome: scopeNote,
        scopeNote,
        level: NivelCurso.INTERMEDIARIO,
        scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
        meetingCadence: 'Quinzenal, quartas-feiras pela manhã',
        constraints: ['on-site', 'sensitive-data'],
        offers: ['Acesso ao processo de trabalho do ambulatório', 'Acompanhamento pela coordenação de regulação'],
        stage: EtapaSubmissao.PUBLICADA,
        publishedAt: new Date('2026-08-10T12:00:00Z'),
      },
    });
    const demandSkillNames = [
      'React',
      'TypeScript',
      'Design de Software',
      'Engenharia de Requisitos',
    ];
    for (const skillName of demandSkillNames) {
      const skillId = skillsByName.get(skillName);
      if (skillId) {
        await prisma.demandSkill.upsert({
          where: { demandId_skillId: { demandId: demand.id, skillId } },
          update: {},
          create: { demandId: demand.id, skillId },
        });
      }
    }
    console.log('Demanda criada:', demand.title);
  }

  // 8. Uma proposta esperando resposta, uma em negociação e um projeto registrado.
  // Com as duas últimas, o Hospital (limite de 3 turmas) ainda tem um lugar.
  const course = await prisma.course.findFirst({
    where: { code: 'IF682', semester: '2026.2', professorId: teacherUser.professor?.id },
  });
  if (partnerUser.partner && course) {
    const examples = [
      {
        title: 'Aviso de vagas remanescentes de consulta',
        problem: 'Consultas desmarcadas na véspera ficam vazias porque ninguém avisa quem está na fila.',
        stage: EstagioProjeto.ENVIADA,
        done: [],
      },
      {
        title: 'Agenda das salas de reabilitação',
        problem: 'Duas equipes marcam a mesma sala porque a agenda é uma planilha impressa.',
        stage: EstagioProjeto.EM_NEGOCIACAO,
        done: [EtapaProjeto.PLANO],
      },
      {
        title: 'Inventário de equipamentos emprestados',
        problem: 'Cadeiras de rodas e muletas emprestadas não voltam porque o registro fica em caderno.',
        stage: EstagioProjeto.REGISTRADA,
        done: [EtapaProjeto.PLANO, EtapaProjeto.KICKOFF, EtapaProjeto.SIGAA],
      },
    ];
    const acceptedAt = new Date('2026-08-24T12:00:00Z');

    for (const { title, problem, stage, done } of examples) {
      const existing = await prisma.demand.findFirst({
        where: { partnerId: partnerUser.partner.id, title },
        select: { id: true },
      });
      if (existing) continue;

      const demand = {
        title,
        problem,
        description: problem,
        affectedAudience: 'Pacientes e equipe do hospital.',
        expectedOutcome: 'Protótipo testado com a equipe do setor.',
        meetingCadence: 'Quinzenal, por vídeo',
      };
      const teams = 2;
      const accepted = buildAcceptedProject(acceptedAt, calendar, demand, course, teams);
      await prisma.demand.create({
        data: {
          ...demand,
          partnerId: partnerUser.partner.id,
          scopeNote: demand.expectedOutcome,
          level: NivelCurso.INTERMEDIARIO,
          scopeFit: ViabilidadeEscopo.CABE_NO_SEMESTRE,
          offers: ['Conversa com a equipe do setor'],
          stage: EtapaSubmissao.PUBLICADA,
          publishedAt: new Date('2026-08-12T12:00:00Z'),
          projects: {
            create: {
              courseId: course.id,
              title,
              teams,
              stage,
              message: 'A turma já fez um painel parecido e pode começar pelo levantamento.',
              messageAuthorId: course.professorId,
              createdAt: new Date('2026-08-20T12:00:00Z'),
              ...(stage === EstagioProjeto.REGISTRADA && { sigaaCode: 'PJ-DEMO-001' }),
              ...(stage !== EstagioProjeto.ENVIADA && {
                ...accepted,
                milestones: {
                  create: accepted.milestones.create.map((milestone) => ({
                    ...milestone,
                    doneAt: done.some((step) => step === milestone.step) 
                      ? new Date(`${toDay(milestone.dueAt)}T12:00:00Z`)
                      : null,
                  })),
                },
              }),
            },
          },
        },
      });
    }
    console.log('Propostas e projetos de exemplo:', examples.length);
  }

  console.log('Seed concluído com sucesso!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
