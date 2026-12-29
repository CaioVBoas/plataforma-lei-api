import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Notices } from './notices.service';

describe('Notices', () => {
  it('não grava nada com o e-mail desligado', async () => {
    const notices = new Notices(new ConfigService({ MAIL_ENABLED: 'false' }));
    // Qualquer consulta quebraria num banco vazio.
    const tx = {} as Prisma.TransactionClient;

    await notices.project(tx, 1, 'proposal_received');
    await notices.questionAsked(tx, 1);
    await notices.questionAnswered(tx, 1);
    await notices.invited(tx, 1);
    await notices.overdueSteps(tx, new Date());
    await notices.seatsOpened(tx, [1], 'project-1');
  });
});
