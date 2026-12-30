import { ConfigService } from '@nestjs/config';
import { SendMailOptions } from '../notifications/emailSender';
import { ALERT_INTERVAL_MS, ErrorAlertService } from './errorAlert.service';

describe('ErrorAlertService', () => {
  const send = jest.fn<Promise<void>, [SendMailOptions]>();
  const service = (to: string) =>
    new ErrorAlertService({ get: () => to } as unknown as ConfigService, {
      send,
    });

  beforeEach(() => {
    jest.useFakeTimers();
    send.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => jest.useRealTimers());

  it('fica desligado sem endereço', () => {
    service('  ').record('erro');

    expect(send).not.toHaveBeenCalled();
  });

  it('envia o primeiro na hora e junta os seguintes até fechar o intervalo', async () => {
    const alert = service('time@exemplo.org');

    alert.record('inicial');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].to).toBe('time@exemplo.org');

    for (let i = 0; i < 12; i++) alert.record(`seguinte ${i}`);
    await jest.advanceTimersByTimeAsync(ALERT_INTERVAL_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledTimes(2);
    const { text } = send.mock.calls[1][0];
    expect(text).toContain('12 erros');
    expect(text).toContain('seguinte 9');
    expect(text).not.toContain('seguinte 10');
    expect(text).not.toContain('inicial');
  });

  it('lista os erros da API mesmo com muitos do site antes', async () => {
    const alert = service('time@exemplo.org');
    alert.record('inicial');

    for (let i = 0; i < 12; i++) alert.record(`site ${i}`, 'site');
    alert.record('falha da API');
    await jest.advanceTimersByTimeAsync(ALERT_INTERVAL_MS);

    const { text } = send.mock.calls[1][0];
    expect(text).toContain('13 erros');
    expect(text).toContain('falha da API');
  });

  it('não insiste nem estoura quando o envio falha', async () => {
    send.mockRejectedValue(new Error('SMTP fora do ar'));
    const alert = service('time@exemplo.org');

    alert.record('erro');
    await jest.advanceTimersByTimeAsync(ALERT_INTERVAL_MS * 3);

    expect(send).toHaveBeenCalledTimes(1);
  });
});
