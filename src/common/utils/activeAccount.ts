import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { isDeletedEmail } from './deletedAccount';

/**
 * Escreve só se a conta ainda existir, travando a linha dela até o fim. Sem a
 * trava, um pedido que já passou pelo login gravaria dados pessoais de volta
 * numa conta excluída nesse meio tempo.
 */
export function withActiveAccount<T>(
  prisma: PrismaService,
  userId: number,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const [user] = await tx.$queryRaw<{ email: string }[]>`
      SELECT "email" FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    if (!user || isDeletedEmail(user.email)) {
      throw new NotFoundException('Esta conta já foi excluída.');
    }
    return write(tx);
  });
}
