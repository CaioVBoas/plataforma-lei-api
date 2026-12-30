import { Logger } from '@nestjs/common';
import {
  CLIENT_ERRORS_PER_MINUTE,
  ClientErrorsService,
} from './clientErrors.service';
import { ErrorAlertService } from './errorAlert.service';

describe('ClientErrorsService', () => {
  const record = jest.fn<void, [string]>();
  let log: jest.SpyInstance;
  let service: ClientErrorsService;

  beforeEach(() => {
    jest.useFakeTimers();
    record.mockReset();
    log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    service = new ClientErrorsService({
      record,
    } as unknown as ErrorAlertService);
  });
  afterEach(() => {
    jest.useRealTimers();
    log.mockRestore();
  });

  it('registra numa linha, sem contato nem query', () => {
    service.register({
      message: 'quebrou para a@exemplo.org\nERROR falso',
      stack:
        'TypeError\n    at f (https://site.invalid/a.js?chave=segredo:1:2)',
      path: '/projetos/:id?aba=plano',
    });

    const [[line]] = log.mock.calls as [string][];
    expect(line).toContain('caminho=/projetos/:id mensagem=quebrou para');
    expect(line).toContain('a.js:1:2');
    expect(line).not.toMatch(/\n|a@exemplo|segredo|aba=/);
  });

  it('manda ao alerta sem a pilha e sem links', () => {
    service.register({
      message: 'veja https://site.invalid/entrar',
      stack: 'pilha-longa',
      path: '/',
    });

    expect(record.mock.calls[0][0]).toContain('site / veja [link]');
    expect(record.mock.calls[0][0]).not.toMatch(/invalid|pilha-longa/);
  });

  it('não deixa meio link no alerta quando a mensagem é cortada', () => {
    service.register({
      message: `${'x'.repeat(120)} http://site.invalid/um-caminho-bem-comprido`,
      path: '/',
    });

    expect(record.mock.calls[0][0]).toMatch(/x \[link\]$/);
  });

  it('tira do log a query inteira, mesmo com outro endereço dentro', () => {
    service.register({
      message:
        'https://a.invalid/x?volta=https://b.invalid/y&chave=segredo e /tela?chave=segredo',
      path: '/',
    });

    const [[line]] = log.mock.calls as [string][];
    expect(line).toContain('mensagem=https://a.invalid/x e /tela');
    expect(line).not.toContain('segredo');
  });

  it('descarta o que passa do limite e volta a registrar no minuto seguinte', () => {
    const report = () => service.register({ message: 'x', path: '/' });

    for (let i = 0; i < CLIENT_ERRORS_PER_MINUTE + 5; i++) report();
    expect(log).toHaveBeenCalledTimes(CLIENT_ERRORS_PER_MINUTE);
    expect(record).toHaveBeenCalledTimes(CLIENT_ERRORS_PER_MINUTE);

    jest.advanceTimersByTime(60_000);
    report();
    expect(log).toHaveBeenCalledTimes(CLIENT_ERRORS_PER_MINUTE + 1);
  });
});
