import { escapeHtml, renderBaseLayout } from './baseLayout';

interface ErrorAlertInput {
  count: number;
  lines: string[];
}

// O assunto não leva texto do erro: o `MailService` o registra em log.
export function renderErrorAlert({ count, lines }: ErrorAlertInput): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = 'Erros na Plataforma LEI';
  const intro =
    count === 1
      ? '1 erro desde o último alerta.'
      : `${count} erros desde o último alerta.`;
  const rest =
    count > lines.length
      ? `Estão listados os primeiros ${lines.length}. Os demais estão no log da API.`
      : 'A linha completa de cada um está no log da API.';

  const bodyHtml = `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;">${intro}</p>
<ul style="margin:0 0 16px;padding-left:20px;font-size:13px;line-height:1.5;word-break:break-all;">
${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n')}
</ul>
<p style="margin:0;font-size:14px;line-height:1.5;color:#555555;">${rest}</p>`;

  const bodyText = `${intro}\n\n${lines.join('\n')}\n\n${rest}`;

  return {
    subject,
    ...renderBaseLayout({ title: subject, bodyHtml, bodyText }),
  };
}
