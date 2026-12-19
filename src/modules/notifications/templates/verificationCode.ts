import { escapeHtml, renderBaseLayout } from './baseLayout';

export type VerificationPurpose = 'cadastro' | 'senha';

interface VerificationCodeInput {
  code: string;
  purpose: VerificationPurpose;
  expiresInMinutes: number;
}

const COPY: Record<
  VerificationPurpose,
  { subject: string; title: string; intro: string }
> = {
  cadastro: {
    subject: 'Confirme seu e-mail no L.E.I.',
    title: 'Confirme seu e-mail',
    intro: 'Use o código abaixo para concluir seu cadastro no L.E.I.',
  },
  senha: {
    subject: 'Redefinição de senha no L.E.I.',
    title: 'Redefina sua senha',
    intro: 'Use o código abaixo para criar uma senha nova no L.E.I.',
  },
};

/**
 * E-mail do código de 6 números. O código fica só no corpo: o assunto é
 * registrado em log pelo `MailService` e não deve carregar o segredo.
 */
export function renderVerificationCode({
  code,
  purpose,
  expiresInMinutes,
}: VerificationCodeInput): { subject: string; html: string; text: string } {
  const { subject, title, intro } = COPY[purpose];
  const validity = `Ele vale por ${expiresInMinutes} minutos.`;
  const ignore = 'Se não foi você quem pediu, ignore este e-mail.';

  const bodyHtml = `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;">${intro}</p>
<p style="margin:0 0 16px;padding:16px;background:#f2f2f2;border-radius:8px;text-align:center;font-size:32px;font-weight:bold;letter-spacing:8px;">${escapeHtml(code)}</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.5;">${validity}</p>
<p style="margin:0;font-size:14px;line-height:1.5;color:#555555;">${ignore}</p>`;

  const bodyText = `${intro}\n\nSeu código: ${code}\n\n${validity}\n${ignore}`;

  return { subject, ...renderBaseLayout({ title, bodyHtml, bodyText }) };
}
