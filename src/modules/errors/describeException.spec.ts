import { ServiceUnavailableException } from '@nestjs/common';
import { describeException } from './describeException';

describe('describeException', () => {
  it('traz nome, mensagem sem contato e a pilha numa linha só', () => {
    const line = describeException(
      new TypeError('falhou com a@exemplo.org\nna segunda linha'),
    );

    expect(line).toContain('TypeError: falhou com [e-mail removido]');
    expect(line).toMatch(/\| at .+:\d+:\d+/);
    expect(line).not.toMatch(/\n|a@exemplo/);
  });

  it('não repete a mensagem de erro do banco, nem a linha dela que imita a pilha', () => {
    class PrismaClientKnownRequestError extends Error {
      code = 'P2002';
    }
    const line = describeException(
      new PrismaClientKnownRequestError(
        'Unique constraint\n    at Maria Exemplo (x:1:1)',
      ),
    );

    expect(line).toContain('PrismaClientKnownRequestError, código P2002');
    expect(line).not.toMatch(/Unique|Maria/);
  });

  it('não repete a mensagem do SMTP nem a que cita o texto recebido', () => {
    const smtp = Object.assign(new Error('550 recusado para Maria'), {
      responseCode: 550,
    });

    expect(describeException(smtp)).toContain('Error, resposta 550');
    expect(describeException(smtp)).not.toContain('Maria');
    expect(
      describeException(new SyntaxError('"Maria" inválido')),
    ).not.toContain('Maria');
  });

  it('mantém o texto das exceções da própria API', () => {
    expect(
      describeException(new ServiceUnavailableException('Sem e-mail agora.')),
    ).toContain('ServiceUnavailableException: Sem e-mail agora.');
  });

  it('não repete o valor de algo lançado que não é erro', () => {
    expect(describeException('Maria')).toBe('valor lançado: string');
  });
});
