import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { eraseRunTextsOfDeparted } from './runErasure';

/**
 * Ao subir: uma chamada que a API perdeu no meio pode ter gravado texto de quem
 * já saiu da plataforma.
 */
@Injectable()
export class DepartedRunsCleanup implements OnModuleInit {
  private readonly logger = new Logger(DepartedRunsCleanup.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Espera terminar: sem isso, o desligamento pode fechar o banco no meio. Não
   * impede a API de subir; registra só o tipo do erro.
   */
  async onModuleInit(): Promise<void> {
    try {
      await eraseRunTextsOfDeparted(this.prisma);
    } catch (error) {
      const type = error instanceof Error ? error.name : typeof error;
      this.logger.error(
        `Não foi possível apagar textos de quem saiu da plataforma (${type}).`,
      );
    }
  }
}
