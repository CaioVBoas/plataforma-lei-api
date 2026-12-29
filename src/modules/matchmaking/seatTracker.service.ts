import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Notices } from '../notices/notices.service';
import { trackSeats } from '../projects/projects.workflow';
import { MatchQueue } from './matchQueue.service';

/** O que muda no resto quando uma demanda entra no cardápio ou sai dele. */
@Injectable()
export class SeatTracker {
  constructor(
    private readonly notices: Notices,
    private readonly matchQueue: MatchQueue,
  ) {}

  /**
   * Chame antes da mudança, na mesma transação; o que ela devolve, depois.
   * Quem pediu "Avise-me" é avisado, a demanda que voltou entra na fila do
   * match e as vagas de indicação são preenchidas.
   */
  async track(
    tx: Prisma.TransactionClient,
    partners: Prisma.PartnerWhereInput,
  ): Promise<(cause: string) => Promise<void>> {
    const compare = await trackSeats(tx, partners);
    return async (cause) => {
      const { opened, closed } = await compare();
      await this.notices.seatsOpened(tx, opened, cause);
      await this.matchQueue.menuChanged(tx, opened, closed);
    };
  }
}
