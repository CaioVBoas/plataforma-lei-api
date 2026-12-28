import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class EndReasonDto {
  @ApiProperty({
    required: false,
    maxLength: 500,
    description: 'Motivo, visível para o outro lado',
  })
  @IsString()
  @MaxLength(500, { message: 'O motivo passa de 500 caracteres.' })
  @IsOptional()
  reason?: string;
}
