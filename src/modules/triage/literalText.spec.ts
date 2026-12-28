import { findLiteral } from './literalText';

const SOURCE =
  '1. Introdução à  Computação\n• Interação Humano–Computador; HTML5 e CSS.';

describe('findLiteral', () => {
  it.each([
    ['introducao a computacao', 'Introdução à Computação'],
    ['Interação humano-computador', 'Interação Humano–Computador'],
    ['Computação Interação', 'Computação • Interação'],
    ['css', 'CSS'],
  ])('acha "%s" e devolve como está na fonte', (quote, expected) => {
    expect(findLiteral(SOURCE, quote)).toBe(expected);
  });

  it.each(['HTML', 'Introdução à Programação', '', ' ... '])(
    'não acha "%s"',
    (quote) => {
      expect(findLiteral(SOURCE, quote)).toBeNull();
    },
  );

  it('entende acento decomposto', () => {
    expect(findLiteral('Programação Web'.normalize('NFD'), 'programação')).toBe(
      'Programação'.normalize('NFD'),
    );
  });
});
