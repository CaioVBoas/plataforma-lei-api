import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import { MaxCharacters } from '../../../common/validation/maxCharacters';

export class CreatePanelRequestDto {
  @ApiProperty({
    maxLength: 1000,
    example: 'Podemos passar a entrega parcial para a semana seguinte?',
  })
  @IsString()
  @Matches(/\S/, { message: 'Escreva o que precisa ser ajustado.' })
  @MaxCharacters(1000, { message: 'O pedido passa de 1000 caracteres.' })
  text: string;
}
