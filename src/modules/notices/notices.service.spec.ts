import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { InvitationThreshold } from '../matchmaking/invitationThreshold';
import { Notices } from './notices.service';

describe('Notices', () => {
  it('não grava nada com o e-mail desligado', async () => {
    const config = new ConfigService({ MAIL_ENABLED: 'false' });
    const notices = new Notices(config, new InvitationThreshold(config));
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
