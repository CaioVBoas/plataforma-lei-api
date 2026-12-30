import { SituacaoCadastro } from '@prisma/client';
import { toSignupStatus } from './signupStatus.mapper';

describe('toSignupStatus', () => {
  it.each([
    [SituacaoCadastro.EM_ANALISE, 'PENDING'],
    [SituacaoCadastro.APROVADO, 'APPROVED'],
    [SituacaoCadastro.RECUSADO, 'REJECTED'],
  ])('traduz %s para %s', (situacao, expected) => {
    expect(toSignupStatus(situacao)).toBe(expected);
  });
});
