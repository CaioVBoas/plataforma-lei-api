import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { z } from 'zod';
import { PrismaModule } from '../../database/prisma.module';
import { PrismaService } from '../../database/prisma.service';
import { AiModule } from './ai.module';
import { AiService } from './ai.service';
import { AiRunsService } from './aiRuns.service';

describe('AiModule', () => {
  const variables = ['AI_PROVIDER', 'GEMINI_API_KEY'];
  const original = variables.map((name) => process.env[name]);
  const findMany = jest.fn().mockResolvedValue([]);

  beforeAll(() => variables.forEach((name) => delete process.env[name]));
  afterAll(() =>
    variables.forEach((name, index) => {
      if (original[index] !== undefined) process.env[name] = original[index];
    }),
  );

  function compile() {
    return Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        AiModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({ aiRun: { findMany } })
      .compile();
  }

  it('sobe sem nenhuma variável e responde que a IA está indisponível', async () => {
    const module = await compile();

    await expect(
      module.get(AiService).run({
        kind: 'TRIAGEM',
        demandId: null,
        prompt: { version: '1', system: '' },
        input: {},
        schema: z.object({}),
      }),
    ).resolves.toEqual({
      ok: false,
      reason: 'INDISPONIVEL',
      runIds: [],
    });
  });

  it('consulta as execuções de uma demanda em ordem', async () => {
    const module = await compile();

    await module.get(AiRunsService).listByDemand(7);

    expect(findMany).toHaveBeenCalledWith({
      where: { demandId: 7 },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  });
});
