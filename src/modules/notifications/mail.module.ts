import { Global, Module } from '@nestjs/common';
import { EmailSender } from './emailSender';
import { MailService } from './mail.service';

@Global()
@Module({
  providers: [
    MailService,
    // Quem envia e-mail pede `EmailSender`; trocar de provedor é mudar só esta linha.
    { provide: EmailSender, useExisting: MailService },
  ],
  exports: [MailService, EmailSender],
})
export class MailModule {}
