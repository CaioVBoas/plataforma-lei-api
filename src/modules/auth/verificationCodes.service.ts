import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AccessRoleParam } from './dto/passwordReset.dto';
import { getJwtSecret } from './jwt-secret';

export const CODE_RESEND_SECONDS = 30;
export const CODE_TTL_MS = 10 * 60 * 1000;
const EXPIRED_KEPT_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export type CodePurpose = 'cadastro' | 'senha';

interface CodeKey {
  purpose: CodePurpose;
  role: AccessRoleParam;
  email: string;
}

const codeKey = (
  purpose: CodePurpose,
  role: AccessRoleParam,
  email: string,
): CodeKey => ({ purpose, role, email: email.trim().toLowerCase() });

/**
 * Códigos de cadastro e de senha. Ficam no banco para valer depois de um
 * reinício; cada passo é uma escrita condicionada, porque pedidos simultâneos
 * disputam a mesma linha.
 */
@Injectable()
export class VerificationCodesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Gera um código e o entrega por `deliver`. Se a entrega falha, ele é apagado. */
  async issue(
    purpose: CodePurpose,
    role: AccessRoleParam,
    email: string,
    deliver: (code: string) => Promise<void>,
  ): Promise<string> {
    const key = codeKey(purpose, role, email);
    const now = Date.now();
    await this.prisma.verificationCode.deleteMany({
      where: { expiresAt: { lt: new Date(now - EXPIRED_KEPT_MS) } },
    });
    // O código é um segredo: `Math.random()` é previsível, `randomInt` não.
    const code = String(randomInt(100000, 1000000));
    const pending = {
      codeHash: this.hash(key, code),
      sentAt: new Date(now),
      expiresAt: new Date(now + CODE_TTL_MS),
      attempts: 0,
    };
    await this.reserve(key, pending);
    try {
      await deliver(code);
    } catch (error) {
      // Sem e-mail entregue, o código não serve a ninguém; apagar evita
      // prender o usuário na espera de reenvio sem ele ter recebido nada.
      await this.prisma.verificationCode.deleteMany({
        where: { ...key, codeHash: pending.codeHash, sentAt: pending.sentAt },
      });
      throw error;
    }
    return code;
  }

  /**
   * Gasta o código. Roda fora da transação de quem chama: a tentativa precisa
   * ficar contada mesmo quando o que vem depois falha.
   */
  async consume(
    purpose: CodePurpose,
    role: AccessRoleParam,
    email: string,
    code: string,
  ): Promise<void> {
    const key = codeKey(purpose, role, email);
    const [pending] = await this.prisma.verificationCode.updateManyAndReturn({
      where: key,
      data: { attempts: { increment: 1 } },
      select: { codeHash: true, expiresAt: true, attempts: true },
    });
    if (!pending) {
      throw new BadRequestException('Peça um código primeiro.');
    }
    if (Date.now() > pending.expiresAt.getTime()) {
      throw new BadRequestException(
        'O código venceu. Toque em "Enviar outro código".',
      );
    }
    if (pending.attempts > MAX_ATTEMPTS) {
      throw new BadRequestException(
        'Muitas tentativas. Toque em "Enviar outro código".',
      );
    }
    const typed = this.hash(key, code.replace(/\D/g, ''));
    if (!timingSafeEqual(Buffer.from(typed), Buffer.from(pending.codeHash))) {
      throw new BadRequestException(
        'Código incorreto. Confira os 6 números no e-mail.',
      );
    }
    const { count } = await this.prisma.verificationCode.deleteMany({
      where: { ...key, codeHash: pending.codeHash },
    });
    if (count !== 1) {
      throw new BadRequestException('Peça um código primeiro.');
    }
  }

  async discard(tx: Prisma.TransactionClient, email: string): Promise<void> {
    await tx.verificationCode.deleteMany({
      where: { email: email.trim().toLowerCase() },
    });
  }

  /** Cria a linha ou substitui a que já passou da espera; nunca as duas. */
  private async reserve(
    key: CodeKey,
    pending: Omit<Prisma.VerificationCodeCreateManyInput, keyof CodeKey>,
  ): Promise<void> {
    const created = await this.prisma.verificationCode.createMany({
      data: [{ ...key, ...pending }],
      skipDuplicates: true,
    });
    if (created.count === 1) {
      return;
    }
    const now = Date.now();
    const waitMs = CODE_RESEND_SECONDS * 1000;
    const replaced = await this.prisma.verificationCode.updateMany({
      where: { ...key, sentAt: { lte: new Date(now - waitMs) } },
      data: pending,
    });
    if (replaced.count === 1) {
      return;
    }
    const current = await this.prisma.verificationCode.findUnique({
      where: { purpose_role_email: key },
      select: { sentAt: true },
    });
    const elapsed = current ? now - current.sentAt.getTime() : 0;
    const waitSeconds = Math.max(1, Math.ceil((waitMs - elapsed) / 1000));
    throw new BadRequestException(
      `Espere ${waitSeconds} segundos para pedir outro código.`,
    );
  }

  private hash({ purpose, role, email }: CodeKey, code: string): string {
    return createHmac('sha256', getJwtSecret(this.config))
      .update(JSON.stringify([purpose, role, email, code]))
      .digest('hex');
  }
}
