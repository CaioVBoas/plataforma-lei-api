import { ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppController, HEALTH_DB_TIMEOUT_MS } from './app.controller';
import { AppService } from './app.service';
import { PrismaService } from './database/prisma.service';

describe('AppController', () => {
  let appController: AppController;
  const prisma = { $queryRaw: jest.fn() };

  beforeEach(async () => {
    prisma.$queryRaw.mockReset();
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    appController = app.get<AppController>(AppController);
    jest
      .spyOn(appController['logger'], 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('root', () => {
    it('should return "Hello World!"', () => {
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('health', () => {
    it('responde ok quando o banco está acessível', async () => {
      prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

      const health = await appController.getHealth();

      expect(health.status).toBe('ok');
      expect(health.database).toBe('up');
      expect(typeof health.timestamp).toBe('string');
    });

    it('responde 503 sem vazar detalhes quando o banco recusa a conexão', async () => {
      prisma.$queryRaw.mockRejectedValue(
        new Error('connect ECONNREFUSED postgres:5432 senha=segredo'),
      );

      const result = appController.getHealth();

      await expect(result).rejects.toBeInstanceOf(ServiceUnavailableException);
      await result.catch((e: ServiceUnavailableException) => {
        expect(e.getStatus()).toBe(503);
        expect(e.getResponse()).toEqual({ status: 'error', database: 'down' });
      });
    });

    it('responde 503 dentro do limite quando o banco trava, sem deixar timer pendente', async () => {
      jest.useFakeTimers();
      // Consulta que nunca resolve (banco travado).
      prisma.$queryRaw.mockReturnValue(new Promise(() => undefined));

      const result = appController.getHealth();
      const assertion = expect(result).rejects.toMatchObject({
        response: { status: 'error', database: 'down' },
      });
      await jest.advanceTimersByTimeAsync(HEALTH_DB_TIMEOUT_MS);
      await assertion;

      expect(jest.getTimerCount()).toBe(0);
    });

    it('limpa o timer quando a consulta responde', async () => {
      jest.useFakeTimers();
      prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

      await appController.getHealth();

      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
