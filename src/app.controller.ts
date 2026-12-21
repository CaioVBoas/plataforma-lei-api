import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AppService } from './app.service';
import { PrismaService } from './database/prisma.service';

// Abaixo do timeout de 5s do HEALTHCHECK do Dockerfile, para a API responder
// 503 em vez de deixar o Docker estourar o tempo se o banco travar.
export const HEALTH_DB_TIMEOUT_MS = 3000;

@Controller()
export class AppController {
  private readonly logger = new Logger(AppController.name);

  constructor(
    private readonly appService: AppService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Get('health')
  async getHealth(): Promise<{
    status: string;
    database: string;
    timestamp: string;
  }> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('timeout na consulta ao banco')),
        HEALTH_DB_TIMEOUT_MS,
      );
    });
    const query = this.prisma.$queryRaw`SELECT 1`;
    // Se o timeout vencer, a query ainda pode rejeitar depois; evita rejeição não tratada.
    query.catch(() => undefined);

    try {
      await Promise.race([query, timeout]);
    } catch (error) {
      // Detalhes só no log do servidor; a resposta não expõe dados de conexão.
      this.logger.error(
        `Healthcheck do banco falhou: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'down',
      });
    } finally {
      clearTimeout(timer);
    }

    return {
      status: 'ok',
      database: 'up',
      timestamp: new Date().toISOString(),
    };
  }
}
