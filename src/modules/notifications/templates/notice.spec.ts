import { renderNotice } from './notice';

const payload = { title: 'Fila', path: '/projetos/1' };
const textOf = (kind: string, extra: object = {}) =>
  renderNotice(kind, { ...payload, ...extra }, 'http://plei.invalid').text;

describe('avisos de saída durante o projeto', () => {
  it('diz à organização que o projeto foi pausado', () => {
    expect(textOf('project_paused')).toContain(
      'O docente do projeto "Fila" saiu da plataforma, e o projeto foi pausado. A demanda voltou ao cardápio para outra turma continuar.',
    );
  });

  it.each([
    [
      false,
      'A organização da demanda "Fila" saiu da plataforma. O trabalho com a sua turma pode continuar. Se o projeto ainda não está no SIGAA, você decide se registra ou desiste.',
    ],
    [
      true,
      'A organização do projeto "Fila" saiu da plataforma. O projeto continua com a sua turma. Se precisar de ajuda, fale com o L.E.I.',
    ],
  ])(
    'diz ao docente que a organização saiu (registrado: %s)',
    (registered, body) => {
      expect(textOf('organization_left_project', { registered })).toContain(
        body,
      );
    },
  );
});
