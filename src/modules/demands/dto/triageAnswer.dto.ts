import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Equals, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { trimText } from '../../../common/utils/trimText';
import { CONSENT_REQUIRED } from '../consent';

export class TriageAnswerDto {
  @ApiProperty({
    example: 'São umas trinta pessoas por semana.',
    maxLength: 1000,
  })
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString({ message: 'Escreva a resposta.' })
  @IsNotEmpty({ message: 'Escreva a resposta.' })
  @MaxLength(1000, {
    message: 'A resposta passa de 1000 caracteres. Encurte e tente de novo.',
  })
  answer: string;

  @ApiProperty({ example: true, enum: [true] })
  @Equals(true, { message: CONSENT_REQUIRED })
  consent: boolean;
}
