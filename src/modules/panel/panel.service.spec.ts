import { Test } from '@nestjs/testing';
import { EstagioProjeto, EtapaProjeto, ParteProjeto } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { PanelService } from './panel.service';

describe('PanelService', () => {
  it('grava conteúdo, datas e histórico na mesma transação', async () => {
    const steps = [
      EtapaProjeto.KICKOFF,
      EtapaProjeto.PARCIAL,
      EtapaProjeto.FINAL,
    ];
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ email: 'docente@ufpe.br' }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          stage: EstagioProjeto.EM_NEGOCIACAO,
          demandId: 10,
          panelVersion: 1,
          scope: 'Antes',
          agreedDeliverable: null,
          milestones: steps.map((step, id) => ({
            id,
            step,
            dueAt: new Date(`2026-10-0${id + 1}`),
            doneAt: null,
          })),
          course: {
            linkDeadline: null,
            midtermAt: null,
            finalAt: null,
            endsAt: null,
            calendar: {
              startsAt: new Date('2026-08-03'),
              linkDeadline: new Date('2026-09-12'),
              midtermAt: new Date('2026-10-09'),
              finalAt: new Date('2026-11-27'),
              endsAt: new Date('2026-12-04'),
            },
          },
          panelRequests: [],
          panelChanges: [],
        }),
        update: jest.fn(),
      },
      projectMilestone: { update: jest.fn() },
      panelChange: { createMany: jest.fn() },
    };
    // Fora da transação não há tabela nenhuma: qualquer escrita solta falha.
    const prisma = {
      $transaction: (run: (client: typeof tx) => unknown) => run(tx),
    };
    const module = await Test.createTestingModule({
      providers: [PanelService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    await module.get(PanelService).update(ParteProjeto.DOCENTE, '7', 1, {
      version: 1,
      scope: 'Depois',
      calendar: { final: '2026-10-20' },
    });

    expect(tx.project.update).toHaveBeenCalledTimes(1);
    expect(tx.projectMilestone.update).toHaveBeenCalledTimes(1);
    expect(tx.panelChange.createMany).toHaveBeenCalledTimes(1);
  });
});
