import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * Versão vigente dos termos de uso e da política de privacidade. O texto ainda
 * é provisório (PLEI-93): quando ele mudar, a versão muda aqui.
 */
export const TERMS_VERSION = '2026-12-provisorio';

export const TERMS_NOT_ACCEPTED_MESSAGE =
  'Aceite os termos de uso e a política de privacidade para criar a conta.';

export const TERMS_OUTDATED_MESSAGE =
  'Os termos mudaram. Leia a versão nova e aceite de novo.';

/** O site decide o que fazer pelo `code`, não pelo texto. */
export function assertCurrentTerms(accepted: unknown): void {
  if (typeof accepted !== 'string' || accepted.trim() === '') {
    throw new BadRequestException({
      statusCode: 400,
      error: 'Bad Request',
      message: TERMS_NOT_ACCEPTED_MESSAGE,
      code: 'TERMS_NOT_ACCEPTED',
    });
  }
  if (accepted !== TERMS_VERSION) {
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      message: TERMS_OUTDATED_MESSAGE,
      code: 'TERMS_OUTDATED',
    });
  }
}
