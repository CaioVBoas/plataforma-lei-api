import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

export class TriageAnswerDto {
  @ApiProperty({
    example: 'São umas trinta pessoas por semana.',
    maxLength: 1000,
  })
  @IsString({ message: 'Escreva a resposta.' })
  @IsNotEmpty({ message: 'Escreva a resposta.' })
  @MaxLength(1000, {
    message: 'A resposta passa de 1000 caracteres. Encurte e tente de novo.',
  })
  answer: string;
}
