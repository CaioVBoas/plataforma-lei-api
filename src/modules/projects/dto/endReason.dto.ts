import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { MaxCharacters } from '../../../common/validation/maxCharacters';

export class EndReasonDto {
  @ApiProperty({
    required: false,
    maxLength: 500,
    description: 'Motivo, visível para o outro lado',
  })
  @IsString()
  @MaxCharacters(500, { message: 'O motivo passa de 500 caracteres.' })
  @IsOptional()
  reason?: string;
}
