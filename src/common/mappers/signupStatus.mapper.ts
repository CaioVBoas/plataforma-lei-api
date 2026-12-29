import { SituacaoCadastro } from '@prisma/client';

export type SignupStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

/**
 * O banco fala português (`SituacaoCadastro`) e o contrato externo fala
 * inglês. O mapa é total: todo valor do banco tem destino na API.
 */
const SITUACAO_TO_SIGNUP_STATUS: Record<SituacaoCadastro, SignupStatus> = {
  [SituacaoCadastro.EM_ANALISE]: 'PENDING',
  [SituacaoCadastro.APROVADO]: 'APPROVED',
  [SituacaoCadastro.RECUSADO]: 'REJECTED',
};

export function toSignupStatus(situacao: SituacaoCadastro): SignupStatus {
  return SITUACAO_TO_SIGNUP_STATUS[situacao];
}
