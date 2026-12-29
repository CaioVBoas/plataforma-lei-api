import { randomUUID } from 'node:crypto';

/** O que as outras partes leem no lugar do nome de quem excluiu a conta. */
export const DELETED_PROFESSOR_NAME = 'Docente que saiu da plataforma';
export const DELETED_FOCAL_NAME = 'Representante que saiu da plataforma';

export const DELETED_EMAIL_DOMAIN = '@deleted.local';

/** `User.email` é obrigatório e único: a conta anonimizada recebe um aleatório. */
export function createDeletedEmail(): string {
  return `${randomUUID()}${DELETED_EMAIL_DOMAIN}`;
}

/** Ninguém recebe mensagem no e-mail anonimizado, então ele sai vazio na API. */
export function toVisibleEmail(email: string): string {
  return isDeletedEmail(email) ? '' : email;
}

export function isDeletedEmail(email: string): boolean {
  return email.endsWith(DELETED_EMAIL_DOMAIN);
}
