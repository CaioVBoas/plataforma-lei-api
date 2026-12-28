import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class CreatePanelRequestDto {
  @ApiProperty({
    maxLength: 1000,
    example: 'Podemos passar a entrega parcial para a semana seguinte?',
  })
  @IsString()
  @Matches(/\S/, { message: 'Escreva o que precisa ser ajustado.' })
  @MaxLength(1000, { message: 'O pedido passa de 1000 caracteres.' })
  text: string;
}
