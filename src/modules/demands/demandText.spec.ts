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

  it('não passa dos limites com palavras enormes', () => {
    const text = 'a'.repeat(2000);

    expect(titleFromText(text)).toHaveLength(80);
    expect(problemFromText(text)).toHaveLength(220);
  });
});
