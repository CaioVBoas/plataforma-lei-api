import { EstagioProjeto, EtapaProjeto, ParteProjeto } from '@prisma/client';
import {
  buildAcceptedProject,
  computeMilestoneDates,
  countsTowardLimit,
  hasSeat,
  isClosed,
  isLinked,
  isRegistered,
  nextStage,
  ProjectAction,
  slotsLeft,
} from './projects.rules';

const STAGES = Object.values(EstagioProjeto);
const ACTIONS: ProjectAction[] = [
  'accept',
  'refuse',
  'withdraw',
  'leave',
  'register',
];
const PARTIES = Object.values(ParteProjeto);

describe('nextStage', () => {
  // Tudo o que não está aqui é proibido.
  const ALLOWED: Record<string, EstagioProjeto> = {
    'ENVIADA accept ORGANIZACAO': EstagioProjeto.EM_NEGOCIACAO,
    'ENVIADA refuse ORGANIZACAO': EstagioProjeto.RECUSADA,
    'ENVIADA withdraw DOCENTE': EstagioProjeto.DESISTIDA,
    'EM_NEGOCIACAO withdraw DOCENTE': EstagioProjeto.DESISTIDA,
    'EM_NEGOCIACAO withdraw ORGANIZACAO': EstagioProjeto.DESISTIDA,
    'ENVIADA leave DOCENTE': EstagioProjeto.DESISTIDA,
    'EM_NEGOCIACAO leave DOCENTE': EstagioProjeto.DESISTIDA,
    'ENVIADA leave ORGANIZACAO': EstagioProjeto.DESISTIDA,
    'EM_NEGOCIACAO register DOCENTE': EstagioProjeto.REGISTRADA,
  };

  const combinations = STAGES.flatMap((stage) =>
    ACTIONS.flatMap((action) =>
      PARTIES.map((party) => [stage, action, party] as const),
    ),
  );

  it('cobre as 50 combinações', () => {
    expect(combinations).toHaveLength(50);
  });

  it.each(combinations)('%s + %s por %s', (stage, action, party) => {
    expect(nextStage(stage, action, party)).toBe(
      ALLOWED[`${stage} ${action} ${party}`] ?? null,
    );
  });
});

describe('estágios', () => {
  const project = (
    stage: EstagioProjeto,
    closed = false,
    pausedAt: Date | null = null,
  ) => ({
    stage,
    pausedAt,
    milestones: [
      { step: EtapaProjeto.ENCERRAMENTO, doneAt: closed ? new Date() : null },
    ],
  });

  it.each([
    // estágio, encerrado, conta no limite, tem vínculo, registrado
    [EstagioProjeto.ENVIADA, false, false, false, false],
    [EstagioProjeto.EM_NEGOCIACAO, false, true, true, false],
    [EstagioProjeto.REGISTRADA, false, true, true, true],
    [EstagioProjeto.REGISTRADA, true, false, true, true],
    [EstagioProjeto.RECUSADA, false, false, false, false],
    [EstagioProjeto.DESISTIDA, false, false, false, false],
  ])('%s (encerrado: %s)', (stage, closed, counts, linked, registered) => {
    expect(countsTowardLimit(project(stage, closed))).toBe(counts);
    expect(isLinked({ stage })).toBe(linked);
    expect(isRegistered({ stage })).toBe(registered);
    expect(isClosed(project(stage, closed))).toBe(closed);
  });

  it('projeto pausado não ocupa lugar, mas continua registrado e com vínculo', () => {
    const paused = project(EstagioProjeto.REGISTRADA, false, new Date());

    expect(countsTowardLimit(paused)).toBe(false);
    expect(isLinked(paused)).toBe(true);
    expect(isRegistered(paused)).toBe(true);
  });
});

describe('hasSeat', () => {
  const load = (classLimit: number | null, ...projects: number[]) => ({
    classLimit,
    accountDeletedAt: null as Date | null,
    demands: projects.map((count, index) => ({
      id: index + 1,
      _count: { projects: count },
    })),
  });

  it('soma as turmas de todas as demandas da organização', () => {
    expect(hasSeat(load(3, 1, 1, 0), 3)).toBe(true);
    expect(hasSeat(load(3, 1, 2, 0), 3)).toBe(false);
    expect(hasSeat(load(3, 1, 2, 0), 1)).toBe(false);
  });

  it('aceita várias turmas na mesma demanda até o limite', () => {
    expect(hasSeat(load(3, 2), 1)).toBe(true);
    expect(hasSeat(load(3, 3), 1)).toBe(false);
  });

  it('sem limite definido, vale uma turma por demanda', () => {
    expect(hasSeat(load(null, 1, 0), 1)).toBe(false);
    expect(hasSeat(load(null, 1, 0), 2)).toBe(true);
  });

  it('quem excluiu a conta não recebe mais ninguém', () => {
    const deleted = { ...load(3, 0), accountDeletedAt: new Date() };
    expect(hasSeat(deleted, 1)).toBe(false);
  });

  it('acima do limite continua sem lugar', () => {
    expect(hasSeat(load(1, 1, 1), 2)).toBe(false);
    expect(slotsLeft(load(1, 1, 1))).toBe(0);
  });

  it('diz quantos lugares restam, ou nada sem limite definido', () => {
    expect(slotsLeft(load(3, 1, 0))).toBe(2);
    expect(slotsLeft(load(null, 1, 0))).toBeUndefined();
  });
});

describe('buildAcceptedProject', () => {
  const scopeOf = (demand: {
    scopeNote?: string;
    expectedOutcome?: string;
  }) => {
    const date = new Date('2026-08-24');
    const calendar = {
      startsAt: date,
      endsAt: date,
      linkDeadline: date,
      midtermAt: date,
      finalAt: date,
    };
    const source = { title: 'Demanda', ...demand };
    return buildAcceptedProject(date, calendar, source, {}, 1).scope;
  };

  it('começa com o escopo que o docente leu na demanda', () => {
    expect(scopeOf({ scopeNote: 'Recorte', expectedOutcome: 'Ajuda' })).toBe(
      'Recorte',
    );
    expect(scopeOf({ expectedOutcome: 'Ajuda' })).toBe('Ajuda');
    expect(scopeOf({})).toBe('');
    expect(scopeOf({ scopeNote: 'x'.repeat(3000) })).toHaveLength(2000);
  });
});

describe('computeMilestoneDates', () => {
  it.each([
    ['00h30', '2026-08-24T03:30:00Z'],
    ['21h30', '2026-08-25T00:30:00Z'],
  ])('conta os prazos a partir do dia de Recife, às %s', (_, now) => {
    const day = (date: string) => new Date(`${date}T00:00:00Z`);
    const dates = computeMilestoneDates(new Date(now), {
      startsAt: day('2026-08-03'),
      linkDeadline: day('2026-09-13'),
      midtermAt: day('2026-10-09'),
      finalAt: day('2026-11-27'),
      endsAt: day('2026-12-04'),
    });

    expect(dates.PLANO).toEqual(day('2026-08-31'));
    expect(dates.KICKOFF).toEqual(day('2026-09-03'));
    expect(dates.SIGAA).toEqual(day('2026-09-13'));
  });

  it('conta do início do semestre quando o aceite vem antes das aulas', () => {
    const day = (date: string) => new Date(`${date}T00:00:00Z`);
    const dates = computeMilestoneDates(new Date('2027-01-10T12:00:00Z'), {
      startsAt: day('2027-03-01'),
      linkDeadline: day('2027-04-10'),
      midtermAt: day('2027-05-07'),
      finalAt: day('2027-06-25'),
      endsAt: day('2027-07-02'),
    });

    expect(dates.PLANO).toEqual(day('2027-03-08'));
    expect(dates.KICKOFF).toEqual(day('2027-03-21'));
  });
});
