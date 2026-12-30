import { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

/** `FRONTEND_URL` aceita várias origens separadas por vírgula. */
export function corsOptions(frontendUrl?: string): CorsOptions {
  return {
    origin: (frontendUrl || 'http://localhost:5173')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    credentials: true,
    // Sem isso o navegador esconde do site o id do erro.
    exposedHeaders: ['X-Error-Id'],
  };
}
