import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { MaxCharacters } from '../../../common/validation/maxCharacters';

export class ConfirmDeliveryDto {
  @ApiProperty({
    required: false,
    maxLength: 1000,
    description: 'Comentário para os docentes da turma',
  })
  @IsString()
  @MaxCharacters(1000, { message: 'O comentário passa de 1000 caracteres.' })
  @IsOptional()
  comment?: string;
}
