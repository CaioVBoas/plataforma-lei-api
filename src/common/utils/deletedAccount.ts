const DOMAIN = '@deleted.local';

/** Endereço que fica no lugar do e-mail de uma conta excluída com histórico. */
export const deletedAccountEmail = (userId: number): string =>
  `excluido+${userId}+${Date.now()}${DOMAIN}`;

export const isDeletedAccountEmail = (email: string): boolean =>
  email.endsWith(DOMAIN);
