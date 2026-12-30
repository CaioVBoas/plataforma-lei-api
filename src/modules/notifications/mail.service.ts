import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createTransport, Transporter } from 'nodemailer';
import { maskText } from '../../common/utils/maskText';
import { EmailSender, SendMailOptions } from './emailSender';
import { isMailEnabled } from './mailEnabled';

export type { SendMailOptions } from './emailSender';

const DEFAULT_SMTP_PORT = 587;
const SECURE_SMTP_PORT = 465;
const DEFAULT_FROM = 'no-reply@localhost';
// Sem prazo, um SMTP travado prenderia a requisição do usuário indefinidamente.
const SMTP_TIMEOUT_MS = 10_000;

@Injectable()
export class MailService implements EmailSender {
  private readonly logger = new Logger(MailService.name);
  private readonly transporter: Transporter;
  private readonly from: string;
  private readonly smtpPass?: string;
  private readonly logOnly: boolean;

  constructor(config: ConfigService) {
    const enabled = isMailEnabled(config);
    const host = config.get<string>('SMTP_HOST')?.trim();
    const from = config.get<string>('MAIL_FROM')?.trim();

    this.from = from || DEFAULT_FROM;
    this.logOnly = !enabled;

    if (this.logOnly) {
      this.transporter = createTransport({ jsonTransport: true });
      // APP_ENV, não NODE_ENV: a imagem Docker fixa NODE_ENV=production até no local.
      if (config.get<string>('APP_ENV') === 'production') {
        this.logger.warn(
          'MAIL_ENABLED não é "true" em produção: nenhum e-mail será enviado.',
        );
      }
      return;
    }

    if (!host)
      throw new Error('SMTP_HOST é obrigatório com MAIL_ENABLED=true.');
    if (!from)
      throw new Error('MAIL_FROM é obrigatório com MAIL_ENABLED=true.');

    const rawPort = config.get<string>('SMTP_PORT')?.trim();
    const port = rawPort ? Number(rawPort) : DEFAULT_SMTP_PORT;
    if (!Number.isInteger(port) || port <= 0) {
      throw new Error(`SMTP_PORT inválido: ${rawPort}.`);
    }

    const user = config.get<string>('SMTP_USER')?.trim();
    this.smtpPass = config.get<string>('SMTP_PASS');
    if (user && !this.smtpPass) {
      throw new Error(
        'SMTP_PASS é obrigatório quando SMTP_USER está definido.',
      );
    }

    this.transporter = createTransport({
      host,
      port,
      secure: port === SECURE_SMTP_PORT,
      connectionTimeout: SMTP_TIMEOUT_MS,
      greetingTimeout: SMTP_TIMEOUT_MS,
      socketTimeout: SMTP_TIMEOUT_MS,
      ...(user ? { auth: { user, pass: this.smtpPass } } : {}),
    });
  }

  async send(options: SendMailOptions): Promise<void> {
    try {
      await this.transporter.sendMail({ from: this.from, ...options });
    } catch (error) {
      this.logger.error(`Falha ao enviar e-mail: ${this.redact(error)}`);
      throw new ServiceUnavailableException(
        'Não foi possível enviar o e-mail agora.',
      );
    }

    if (this.logOnly) {
      const to = Array.isArray(options.to) ? options.to.join(', ') : options.to;
      this.logger.log(
        `E-mail não enviado (modo log): "${options.subject}" → ${to}`,
      );
    }
  }

  private redact(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    // O servidor costuma repetir o endereço do destinatário na recusa.
    return maskText(
      this.smtpPass ? message.split(this.smtpPass).join('***') : message,
    );
  }
}
