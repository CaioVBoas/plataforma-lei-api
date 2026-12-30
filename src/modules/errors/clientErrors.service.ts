import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { linksIn } from '../../common/utils/maskText';
import { ClientErrorDto } from './dto/clientError.dto';
import { ErrorAlertService } from './errorAlert.service';
import { safeText } from './errorText';

export const CLIENT_ERRORS_PER_MINUTE = 30;
const MINUTE_MS = 60_000;
const ALERT_MESSAGE = 150;

@Injectable()
export class ClientErrorsService {
  private readonly logger = new Logger(ClientErrorsService.name);
  private windowStart = -Infinity;
  private received = 0;

  constructor(private readonly alert: ErrorAlertService) {}

  /**
   * A rota é pública, então o limite é global e o que passa dele é descartado
   * em silêncio.
   */
  register({ message, stack, path }: ClientErrorDto): void {
    const now = Date.now();
    if (now - this.windowStart >= MINUTE_MS) {
      this.windowStart = now;
      this.received = 0;
    }
    if (++this.received > CLIENT_ERRORS_PER_MINUTE) return;

    const id = randomUUID();
    const screen = safeText(path.split(/[?#]/)[0]);
    const text = safeText(message);
    const trace = stack ? ` pilha=${safeText(stack)}` : '';
    this.logger.error(
      `Erro no site ${id}: caminho=${screen} mensagem=${text}${trace}`,
    );

    // O e-mail não leva endereços: qualquer um chama a rota, e um link nela
    // chegaria clicável a quem lê o alerta.
    const summary = linksIn(`${screen} ${text}`).reduce(
      (line, link) => line.replace(link, '[link]'),
      `${screen} ${text.slice(0, ALERT_MESSAGE)}`,
    );
    this.alert.record(`${id} site ${summary}`);
  }
}
