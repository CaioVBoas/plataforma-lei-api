import { corsOptions } from './corsOptions';

describe('corsOptions', () => {
  it('aceita várias origens e deixa o site ler o id do erro', () => {
    expect(corsOptions('http://a.invalid, http://b.invalid,')).toEqual({
      origin: ['http://a.invalid', 'http://b.invalid'],
      credentials: true,
      exposedHeaders: ['X-Error-Id'],
    });
  });

  it('sem configuração, aceita o Vite local', () => {
    expect(corsOptions('').origin).toEqual(['http://localhost:5173']);
  });
});
