import { replaceLiteral } from './literalText';

const SOURCE = 'Falar com José  Exemplo; ou com JOSE\nEXEMPLO, da rua 12.';

describe('replaceLiteral', () => {
  it('troca toda ocorrência, sem ligar para acento, caixa e espaço', () => {
    expect(replaceLiteral(SOURCE, 'jose exemplo', '[x]')).toBe(
      'Falar com [x]; ou com [x], da rua 12.',
    );
  });

  it.each(['Exemp', 'José da rua', '', ' ... '])(
    'não troca "%s", que não está no texto',
    (quote) => {
      expect(replaceLiteral(SOURCE, quote, '[x]')).toBe(SOURCE);
    },
  );

  it('entende acento decomposto', () => {
    const source = 'Falar com José, hoje'.normalize('NFD');

    expect(replaceLiteral(source, 'José', '[x]')).toBe('Falar com [x], hoje');
  });
});
