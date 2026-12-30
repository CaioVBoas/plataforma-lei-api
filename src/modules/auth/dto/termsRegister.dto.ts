import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';
import { TERMS_VERSION } from '../../terms/terms';
import { BaseRegisterDto } from './baseRegister.dto';

export class TermsRegisterDto extends BaseRegisterDto {
  // Conferido no service, e não aqui, para o erro sair com `code` também
  // quando o campo não vem.
  @ApiProperty({
    example: TERMS_VERSION,
    description: 'A versão que `GET /terms` devolve, aceita por quem cadastra',
  })
  @Allow()
  acceptedTermsVersion: string;
}
