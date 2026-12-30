import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ForcaMatch } from '@prisma/client';

const VARIABLE = 'AUTOMATIC_INVITATION_MIN_STRENGTH';

/** Os matches que geram indicação em cada limiar, do mais forte ao mais fraco. */
const ACCEPTED = new Map<string, ForcaMatch[]>([
  ['strong', [ForcaMatch.FORTE]],
  ['good', [ForcaMatch.FORTE, ForcaMatch.BOA]],
]);

/** Valor errado impede a API de subir: ele mudaria quem recebe indicação. */
@Injectable()
export class InvitationThreshold {
  readonly strengths: ForcaMatch[];

  constructor(config: ConfigService) {
    // O Compose repassa variável não definida como texto vazio
    const value =
      config.get<string>(VARIABLE)?.trim().toLowerCase() || 'strong';
    const strengths = ACCEPTED.get(value);
    if (!strengths) {
      throw new Error(`${VARIABLE} inválido: "${value}". Use strong ou good.`);
    }
    this.strengths = strengths;
  }
}
