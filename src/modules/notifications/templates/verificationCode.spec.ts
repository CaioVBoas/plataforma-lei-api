import { renderVerificationCode } from './verificationCode';

const base = { code: '482913', expiresInMinutes: 10 };

describe('renderVerificationCode', () => {
  it.each(['cadastro', 'senha'] as const)(
    'traz o código e a validade em HTML e texto (%s)',
    (purpose) => {
      const { html, text } = renderVerificationCode({ ...base, purpose });

      expect(html).toContain('482913');
      expect(text).toContain('482913');
      expect(html).toContain('10 minutos');
      expect(text).toContain('10 minutos');
    },
  );

  it('nunca coloca o código no assunto', () => {
    for (const purpose of ['cadastro', 'senha'] as const) {
      const { subject } = renderVerificationCode({ ...base, purpose });
      expect(subject).not.toContain('482913');
    }
  });

  it('usa texto próprio para cadastro e para recuperação de senha', () => {
    const cadastro = renderVerificationCode({ ...base, purpose: 'cadastro' });
    const senha = renderVerificationCode({ ...base, purpose: 'senha' });

    expect(cadastro.subject).not.toBe(senha.subject);
    expect(cadastro.text).toContain('cadastro');
    expect(senha.text).toContain('senha nova');
  });

  it('orienta a ignorar o e-mail quando não foi o usuário', () => {
    const { html, text } = renderVerificationCode({
      ...base,
      purpose: 'senha',
    });

    expect(html).toContain('ignore este e-mail');
    expect(text).toContain('ignore este e-mail');
  });

  it('traz a identidade do L.E.I. no HTML', () => {
    const { html } = renderVerificationCode({ ...base, purpose: 'cadastro' });

    expect(html).toContain('L.E.I.');
    expect(html).toContain('#db1e2f');
  });

  it('gera o texto simples sem tags HTML', () => {
    const { text } = renderVerificationCode({ ...base, purpose: 'cadastro' });

    expect(text).not.toMatch(/<[a-z]/i);
  });

  it('escapa o código no HTML', () => {
    const { html } = renderVerificationCode({
      ...base,
      code: '<b>1</b>',
      purpose: 'cadastro',
    });

    expect(html).not.toContain('<b>1</b>');
    expect(html).toContain('&lt;b&gt;1&lt;/b&gt;');
  });
});
