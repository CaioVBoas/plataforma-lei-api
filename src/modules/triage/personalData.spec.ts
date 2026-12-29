import { hasContact, maskContactData, maskPeople } from './personalData';

const ANSWERS = { today: '', affected: '', wouldHelp: '', canOffer: '' };

function mask(today: string) {
  const { answers, found } = maskContactData({
    answers: { ...ANSWERS, today },
    clarifications: [],
  });
  return { text: answers.today, found };
}

describe('maskContactData', () => {
  it.each([
    ['CPF 000.000.000-00.', 'CPF [documento removido].', 'DOCUMENTO'],
    ['fone (81) 90000-0001', 'fone [telefone removido]', 'TELEFONE'],
    ['zap 81900000001', 'zap [telefone removido]', 'TELEFONE'],
    ['fixo (81) 3000-0001', 'fixo [telefone removido]', 'TELEFONE'],
    ['+55 81 90000-0001', '[telefone removido]', 'TELEFONE'],
    ['a.b@exemplo.org', '[e-mail removido]', 'EMAIL'],
  ])('tira o contato de "%s"', (text, masked, kind) => {
    expect(mask(text)).toEqual({ text: masked, found: [kind] });
  });

  it.each([
    'de 2019-2022 foram 900 mensagens',
    'uns 600 reais, 1.200 famílias, 95 pessoas',
    'CNPJ 00.000.000/0001-00',
    'protocolo 20240001',
  ])('não mexe em "%s"', (text) => {
    expect(mask(text)).toEqual({ text, found: [] });
    expect(hasContact(text)).toBe(false);
  });

  it('limpa as respostas às perguntas, sem devolver a demanda por isso', () => {
    const { clarifications, found } = maskContactData({
      answers: ANSWERS,
      clarifications: [{ question: 'Como avisam?', answer: 'x@exemplo.org' }],
    });

    expect(clarifications[0].answer).toBe('[e-mail removido]');
    expect(found).toEqual([]);
  });
});

describe('maskPeople', () => {
  it('troca toda menção à pessoa e ignora o que não está no texto', () => {
    const { answers, found } = maskPeople(
      {
        answers: {
          ...ANSWERS,
          today: 'Josefa Exemplo da Silva, rua das Acácias 12, é diabética.',
          affected: 'a josefa exemplo da silva',
        },
        clarifications: [],
      },
      [
        { kind: 'NOME', excerpt: 'Josefa Exemplo da Silva' },
        { kind: 'SAUDE', excerpt: 'é diabética' },
        { kind: 'ENDERECO', excerpt: 'avenida que não existe' },
      ],
    );

    expect(answers.today).toBe(
      '[nome removido], rua das Acácias 12, [doença de uma pessoa].',
    );
    expect(answers.affected).toBe('a [nome removido]');
    expect(found).toEqual(['NOME', 'SAUDE']);
  });

  it.each([
    ['Zefa', []],
    ['Dona Zefa', []],
    ['voluntaria Zefa', []],
    ['Zefa da Silva', ['NOME']],
    ['zefa da silva', ['NOME']],
  ])('tira "%s" e só conta nome completo', (name, expected) => {
    const { answers, found } = maskPeople(
      {
        answers: { ...ANSWERS, today: `falar com ${name}.` },
        clarifications: [],
      },
      [{ kind: 'NOME', excerpt: name }],
    );

    expect(answers.today).toBe('falar com [nome removido].');
    expect(found).toEqual(expected);
  });
});
