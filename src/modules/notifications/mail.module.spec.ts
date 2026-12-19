import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { EmailSender } from './emailSender';
import { MailModule } from './mail.module';
import { MailService } from './mail.service';

describe('MailModule', () => {
  it('entrega o MailService quando se pede EmailSender', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        MailModule,
      ],
    }).compile();

    const sender = module.get(EmailSender);

    expect(sender).toBeInstanceOf(MailService);
    expect(sender).toBe(module.get(MailService));
  });
});
