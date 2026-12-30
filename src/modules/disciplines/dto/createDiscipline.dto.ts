import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import { CourseDatesDto } from './courseDates.dto';

/**
 * Nome, código e nível vêm do catálogo; o semestre, do calendário corrente; os
 * co-docentes têm endpoints próprios.
 */
export class CreateDisciplineDto {
  @ApiProperty({
    example: 'desenvolvimento-de-software',
    description: 'Chave de uma cadeira aprovada para o docente.',
  })
  @IsString()
  @IsNotEmpty({ message: 'Escolha uma cadeira.' })
  courseKey: string;

  @ApiProperty({ minimum: 1, example: 40 })
  @IsInt()
  @Min(1, { message: 'A turma precisa ter ao menos um estudante.' })
  students: number;

  @ApiProperty({ type: CourseDatesDto })
  @IsObject({ message: 'Informe as datas da turma.' })
  @ValidateNested()
  @Type(() => CourseDatesDto)
  dates: CourseDatesDto;
}
