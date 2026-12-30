import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { describeException } from './describeException';
import { ErrorAlertService } from './errorAlert.service';

export const ERROR_ID_HEADER = 'X-Error-Id';

/**
 * Registra os erros 5xx sem dado pessoal. A resposta continua a do Nest: o
 * erro inesperado vira aqui a mesma `HttpException` que o filtro padrão
 * escreveria, para ele não registrar a mensagem inteira.
 */
@Injectable()
@Catch()
export class ErrorsFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(ErrorsFilter.name);

  constructor(private readonly alert: ErrorAlertService) {
    super();
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const response =
      exception instanceof HttpException
        ? exception
        : toHttpException(exception);
    const status = response.getStatus();
    if (status >= 500) this.register(exception, status, host);
    super.catch(response, host);
  }

  private register(
    exception: unknown,
    status: number,
    host: ArgumentsHost,
  ): void {
    const http = host.switchToHttp();
    const request = http.getRequest<
      Omit<Request, 'route'> & {
        user?: { userId?: string };
        route?: { path: string };
      }
    >();
    const id = randomUUID();
    // O padrão da rota, nunca a URL: ela leva ids e a query.
    const route = `${request.method} ${request.route?.path ?? '(sem rota)'} ${status}`;
    const user = request.user?.userId ? ` usuario=${request.user.userId}` : '';
    const description = describeException(exception);

    this.logger.error(`Erro ${id}: ${route}${user} ${description}`);
    this.alert.record(`${id} ${route} ${description.split(' | ')[0]}`);

    const reply = http.getResponse<Response>();
    if (!reply.headersSent) reply.setHeader(ERROR_ID_HEADER, id);
  }
}

function toHttpException(exception: unknown): HttpException {
  // Erros do express (corpo grande demais, por exemplo) já trazem o status.
  const { statusCode, message } = (exception ?? {}) as {
    statusCode?: number;
    message?: string;
  };
  const body =
    statusCode && message
      ? { statusCode, message }
      : {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: 'Internal server error',
        };
  return new HttpException(body, body.statusCode);
}
