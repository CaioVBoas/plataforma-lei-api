import { Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { DepartedRunsCleanup } from './departedRunsCleanup.service';

describe('DepartedRunsCleanup', () => {
  it('falha na subida não impede a API e registra só o tipo do erro', async () => {
    const prisma = {
      aiRun: {
        updateMany: jest.fn().mockRejectedValue(new TypeError('olga@ong.org')),
      },
    };
    const error = jest.spyOn(Logger.prototype, 'error').mockReturnValue();

    await expect(
      new DepartedRunsCleanup(
        prisma as unknown as PrismaService,
      ).onModuleInit(),
    ).resolves.toBeUndefined();

    expect(error.mock.calls).toEqual([
      [
        'Não foi possível apagar textos de quem saiu da plataforma (TypeError).',
      ],
    ]);
    error.mockRestore();
  });
});
