import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailSender } from '../notifications/emailSender';
import { renderErrorAlert } from '../notifications/templates/errorAlert';

export const ALERT_INTERVAL_MS = 15 * 60 * 1000;
const MAX_LINES = 10;

/**
 * E-mail com o resumo dos erros, no máximo um por intervalo. O primeiro sai na
 * hora e os seguintes se acumulam. A contagem vive na memória: um reinício
 * perde o que ainda não foi enviado, mas o log fica.
 */
@Injectable()
export class ErrorAlertService implements OnModuleDestroy {
  private readonly logger = new Logger(ErrorAlertService.name);
  private readonly to?: string;
  private lines: string[] = [];
  private count = 0;
  private lastSentAt = -Infinity;
  private timer?: NodeJS.Timeout;

  constructor(
    config: ConfigService,
    private readonly emailSender: EmailSender,
  ) {
    this.to = config.get<string>('ERROR_ALERT_EMAIL')?.trim() || undefined;
  }

  onModuleDestroy() {
    clearTimeout(this.timer);
  }

  /** Não espera o envio: quem registra o erro não pode ficar preso no SMTP. */
  record(line: string): void {
    if (!this.to) return;
    this.count++;
    if (this.lines.length < MAX_LINES) this.lines.push(line);
    if (this.timer) return;
    const wait = this.lastSentAt + ALERT_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      void this.send();
      return;
    }
    this.timer = setTimeout(() => void this.send(), wait);
    this.timer.unref();
  }

  private async send(): Promise<void> {
    const { to, count, lines } = this;
    this.timer = undefined;
    this.count = 0;
    this.lines = [];
    this.lastSentAt = Date.now();
    try {
      await this.emailSender.send({
        to: to!,
        ...renderErrorAlert({ count, lines }),
      });
    } catch {
      // Só log: avisar sobre a falha do aviso não teria fim. O motivo já foi
      // registrado por quem envia.
      this.logger.warn(`Alerta de ${count} erro(s) não saiu.`);
    }
  }
}
