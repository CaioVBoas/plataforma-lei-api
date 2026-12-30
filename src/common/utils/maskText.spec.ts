import { hasMask, maskText } from './maskText';

describe('maskText', () => {
  it('tira telefone, documento e e-mail de um texto solto', () => {
    const masked = maskText(
      'Fale no (81) 90000-0001 ou em a@exemplo.org, CPF 000.000.000-00.',
    );

    expect(masked).not.toMatch(/\d|@/);
    expect(hasMask(masked)).toBe(true);
  });

  it('tira as pessoas informadas e deixa o resto como está', () => {
    const people = [
      { kind: 'NOME' as const, excerpt: 'Josefa Exemplo da Silva' },
    ];

    expect(maskText('josefa exemplo da silva anota tudo', people)).toBe(
      '[nome removido] anota tudo',
    );
    expect(maskText('A voluntária anota tudo', people)).toBe(
      'A voluntária anota tudo',
    );
    expect(hasMask('A voluntária anota tudo')).toBe(false);
  });
});
