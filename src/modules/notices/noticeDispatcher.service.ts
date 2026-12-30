import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailNotice } from '@prisma/client';
import { isDeletedEmail } from '../../common/utils/deletedAccount';
import { recifeDay } from '../../common/utils/recifeDay';
import { PrismaService } from '../../database/prisma.service';
import { EmailSender } from '../notifications/emailSender';
import { NoticePayload, renderNotice } from '../notifications/templates/notice';
import { Notices } from './notices.service';

const TICK_MS = 30_000;
const BATCH = 50;
/**
 * Com a espera máxima, 48 horas dão menos de 30 tentativas. O teto só segura
 * um aviso que faça o processo morrer no meio do envio, repetidamente.
 */
export const MAX_ATTEMPTS = 40;
/** Aviso que não saiu nesse prazo já não interessa a ninguém. */
const VALIDITY_MS = 48 * 60 * 60 * 1000;
/**
 * Enquanto um processo envia, os outros não pegam o mesmo aviso. Tem de passar
 * com folga dos prazos do SMTP; se o processo morrer no meio, o aviso volta.
 */
const LEASE_MS = 5 * 60 * 1000;
const MAX_WAIT_MS = 2 * 60 * 60 * 1000;
/** Quanto o aviso de indicação espera o match ficar pronto para olhar de novo. */
export const MATCH_WAIT_MS = 5 * 60 * 1000;
/** Espera depois de cada falha: 1, 5, 25 minutos e então 2 horas. */
const backoffMs = (attempts: number) =>
  Math.min(60_000 * 5 ** (attempts - 1), MAX_WAIT_MS);

@Injectable()
export class NoticeDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NoticeDispatcher.name);
  private readonly siteUrl: string;
  private timer?: NodeJS.Timeout;
  private running = false;
  private sweptDay?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailSender: EmailSender,
    private readonly notices: Notices,
    config: ConfigService,
  ) {
    // A primeira origem do CORS é o endereço do site.
    this.siteUrl = (
      config.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    )
      .split(',')[0]
      .trim()
      .replace(/\/+$/, '');
  }

  onModuleInit() {
    if (!this.notices.enabled) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** A cada passo envia a fila; uma vez por dia, faz a limpeza e os atrasos. */
  async tick(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const day = recifeDay(now);
      if (day !== this.sweptDay) {
        await this.notices.purge(this.prisma, now);
        await this.notices.overdueSteps(this.prisma, now);
        this.sweptDay = day;
      }
      await this.sendPending();
    } catch (error) {
      this.logger.error(`Falha na rotina de avisos: ${describeError(error)}`);
    } finally {
      this.running = false;
    }
  }

  /** `clock` existe para o teste andar no tempo. */
  async sendPending(clock = () => new Date()): Promise<void> {
    for (let sent = 0; sent < BATCH; sent++) {
      // Lida a cada aviso: a reserva conta a partir de quando ele é pego.
      const now = clock();
      const notice = await this.claim(now);
      if (!notice) return;
      await this.deliver(notice, now);
    }
  }

  /** `SKIP LOCKED`: dois processos nunca reservam a mesma linha. */
  private async claim(now: Date): Promise<EmailNotice | undefined> {
    const lease = new Date(now.getTime() + LEASE_MS);
    const [notice] = await this.prisma.$queryRaw<EmailNotice[]>`
      UPDATE email_notices SET attempts = attempts + 1, "nextAttemptAt" = ${lease}
      WHERE id = (
        SELECT id FROM email_notices
        WHERE "sentAt" IS NULL AND "failedAt" IS NULL AND "nextAttemptAt" <= ${now}
        ORDER BY id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *`;
    return notice;
  }

  private async deliver(notice: EmailNotice, now: Date): Promise<void> {
    // As gravações são `...Many`: a conta pode ser excluída durante o envio, e
    // aí a linha já não existe.
    const where = { id: notice.id };
    // `attempts` passa do limite quando o processo morre no meio do envio.
    if (
      now.getTime() - notice.createdAt.getTime() > VALIDITY_MS ||
      notice.attempts > MAX_ATTEMPTS
    ) {
      await this.prisma.emailNotice.updateMany({
        where,
        data: { failedAt: now },
      });
      return;
    }

    // O endereço é o de agora, não o de quando o aviso nasceu.
    const user = await this.prisma.user.findUnique({
      where: { id: notice.userId },
      select: { email: true },
    });
    if (!user || isDeletedEmail(user.email)) {
      await this.prisma.emailNotice.deleteMany({
        where: { userId: notice.userId },
      });
      return;
    }

    const payload = notice.payload as unknown as NoticePayload;
    const standing = await this.notices.standing(
      this.prisma,
      notice.kind,
      payload,
    );
    if (standing === 'stale') {
      await this.prisma.emailNotice.deleteMany({ where });
      return;
    }
    if (standing === 'recalculating') {
      // Não houve envio: a tentativa volta. A validade do aviso limita a espera
      await this.prisma.emailNotice.updateMany({
        where,
        data: {
          attempts: { decrement: 1 },
          nextAttemptAt: new Date(now.getTime() + MATCH_WAIT_MS),
        },
      });
      return;
    }

    try {
      await this.emailSender.send({
        to: user.email,
        ...renderNotice(notice.kind, payload, this.siteUrl),
      });
    } catch (error) {
      this.logger.warn(
        `Aviso ${notice.id} (${notice.kind}) não saiu na tentativa ${notice.attempts}: ${describeError(error)}`,
      );
      await this.prisma.emailNotice.updateMany({
        where,
        data:
          notice.attempts >= MAX_ATTEMPTS
            ? { failedAt: now }
            : {
                nextAttemptAt: new Date(
                  now.getTime() + backoffMs(notice.attempts),
                ),
              },
      });
      return;
    }
    await this.prisma.emailNotice.updateMany({ where, data: { sentAt: now } });
  }
}

/**
 * Só o nome e os códigos do erro do SMTP. A mensagem pode trazer o endereço do
 * destinatário, e ele não vai para o log.
 */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const { code, responseCode } = error as {
    code?: unknown;
    responseCode?: unknown;
  };
  const parts = [error.name];
  if (typeof code === 'string' || typeof code === 'number') {
    parts.push(`código ${code}`);
  }
  if (typeof responseCode === 'number') {
    parts.push(`resposta ${responseCode}`);
  }
  return parts.join(', ');
}
