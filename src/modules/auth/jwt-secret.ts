import { ConfigService } from '@nestjs/config';

/**
 * Lê o JWT_SECRET da configuração. Não existe valor padrão: sem o segredo a
 * API não sobe, para nunca assinar tokens com uma chave pública no repositório.
 */
export function getJwtSecret(config: ConfigService): string {
  const secret = config.get<string>('JWT_SECRET');
  if (!secret || secret.trim() === '') {
    throw new Error(
      'JWT_SECRET não definido ou vazio. Defina a variável de ambiente JWT_SECRET (veja .env.example).',
    );
  }
  return secret;
}
