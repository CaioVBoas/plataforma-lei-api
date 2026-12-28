import { Injectable } from '@nestjs/common';
import { AiRun } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class AiRunsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Uso interno do time: o registro não é exposto em nenhuma rota. */
  listByDemand(demandId: number): Promise<AiRun[]> {
    return this.prisma.aiRun.findMany({
      where: { demandId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
}
