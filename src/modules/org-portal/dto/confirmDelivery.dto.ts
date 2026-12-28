import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ConfirmDeliveryDto {
  @ApiProperty({
    required: false,
    maxLength: 1000,
    description: 'Comentário para os docentes da turma',
  })
  @IsString()
  @MaxLength(1000, { message: 'O comentário passa de 1000 caracteres.' })
  @IsOptional()
  comment?: string;
}
