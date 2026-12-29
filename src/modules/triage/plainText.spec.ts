import {
  dropInternalSentences,
  lacksAccents,
  usesInternalTerm,
} from './plainText';

describe('lacksAccents', () => {
  it.each(['Qual e a informatica?', 'A organizacao pede', 'Voces nao sabem'])(
    'percebe em "%s"',
    (text) => expect(lacksAccents(text)).toBe(true),
  );

  it.each([
    'Vocês não têm organização na área.',
    'Uma turma cria um painel para a escola.',
    'Maestro, estação e jangada',
  ])('aceita "%s"', (text) => expect(lacksAccents(text)).toBe(false));
});

describe('termos internos', () => {
  it('vale só para o que a organização não escreveu', () => {
    expect(usesInternalTerm('Cabe no semestre.', 'Falta comida.')).toBe(true);
    expect(usesInternalTerm('No Semestre dela.', 'O semestre acaba.')).toBe(
      false,
    );
    expect(usesInternalTerm('Um telescópio viaja.', '')).toBe(false);
  });

  it('tira só a frase que usa o termo', () => {
    expect(
      dropInternalSentences('Falta comida. É inviável agora. Contem mais!', ''),
    ).toBe('Falta comida. Contem mais!');
  });
});
