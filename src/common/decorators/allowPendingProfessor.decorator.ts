import { SetMetadata } from '@nestjs/common';

export const ALLOW_PENDING_PROFESSOR_KEY = 'allowPendingProfessor';

/**
 * Libera uma rota de `@Roles(Role.PROFESSOR)` para o docente que ainda não foi
 * aprovado. Por padrão ele é barrado; só use onde a conta precisa funcionar
 * sem o portal: ver a própria conta, trocar a senha e excluí-la.
 */
export const AllowPendingProfessor = () =>
  SetMetadata(ALLOW_PENDING_PROFESSOR_KEY, true);
