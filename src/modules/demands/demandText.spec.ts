import { problemFromText, titleFromText } from './demandText';

describe('título e frase derivados do texto', () => {
  it('usa as primeiras palavras e a primeira frase', () => {
    const text =
      'Os pacientes esperam meses por um retorno. Ninguém avisa quando a consulta muda.';

    expect(titleFromText(text)).toBe(
      'Os pacientes esperam meses por um retorno. Ninguém…',
    );
    expect(problemFromText(text)).toBe(
      'Os pacientes esperam meses por um retorno.',
    );
  });

  it('mantém o texto curto inteiro', () => {
    expect(titleFromText('  Falta controle  ')).toBe('Falta controle');
    expect(problemFromText('  Falta controle  ')).toBe('Falta controle');
  });

  it.each([
    [
      '1. Falta controle de estoque.\n2. Ninguém avisa.',
      '1. Falta controle de estoque.',
    ],
    ['Oi! A escola não tem horário. E agora?', 'Oi! A escola não tem horário.'],
    ['O Dr. da unidade atende só. Há fila.', 'O Dr. da unidade atende só.'],
  ])('não para num começo que não diz nada: %s', (text, problem) => {
    expect(problemFromText(text)).toBe(problem);
  });

  it('corta entre palavras', () => {
    const word = 'interinstitucional';
    const text = Array(20).fill(word).join(' ');

    expect(titleFromText(text)).toBe(`${Array(4).fill(word).join(' ')}…`);
    expect(problemFromText(text)).toBe(`${Array(11).fill(word).join(' ')}…`);
  });

  it('não passa dos limites com palavras enormes', () => {
    const text = 'a'.repeat(2000);

    expect(titleFromText(text)).toHaveLength(80);
    expect(problemFromText(text)).toHaveLength(220);
  });
});
