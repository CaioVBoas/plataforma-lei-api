import { ConfigService } from '@nestjs/config';

export const isMailEnabled = (config: ConfigService): boolean =>
  config.get<string>('MAIL_ENABLED')?.trim().toLowerCase() === 'true';
