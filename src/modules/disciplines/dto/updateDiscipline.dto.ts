import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { COURSE_LEVELS } from '../../../common/mappers/courseLevel.mapper';
import type { CourseLevel } from '../../../common/mappers/courseLevel.mapper';
import { trimText } from '../../../common/utils/trimText';
import { CourseDatesDto } from './courseDates.dto';

/** Campo que pode faltar, mas não vir nulo. */
const Optional = () =>
  applyDecorators(ValidateIf((_, value) => value !== undefined));

export class UpdateDisciplineDto {
  @ApiPropertyOptional({
    description: 'Só em turma sem cadeira do catálogo.',
    example: 'Projeto de Extensão em Software',
  })
  @Optional()
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome da turma.' })
  name?: string;

  @ApiPropertyOptional({
    description: 'Só em turma sem cadeira do catálogo.',
    example: 'IF1234',
  })
  @Optional()
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString()
  @IsNotEmpty({ message: 'Informe o código da cadeira.' })
  code?: string;

  @ApiPropertyOptional({ enum: COURSE_LEVELS })
  @Optional()
  @IsIn(COURSE_LEVELS, { message: 'Nível inválido.' })
  level?: CourseLevel;

  @ApiPropertyOptional({ minimum: 1 })
  @Optional()
  @IsInt()
  @Min(1, { message: 'A turma precisa ter ao menos um estudante.' })
  students?: number;

  @ApiPropertyOptional({
    minimum: 1,
    description: 'Não pode exceder `students`.',
  })
  @Optional()
  @IsInt()
  @Min(1, { message: 'O tamanho da equipe precisa ser de ao menos 1.' })
  teamSize?: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'Pode ser vazia. Nomes fora do catálogo são criados.',
  })
  @Optional()
  @IsArray()
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value) ? value.map((item) => trimText(item)) : value,
  )
  @IsString({ each: true })
  @IsNotEmpty({ each: true, message: 'Competência não pode ser vazia.' })
  skills?: string[];

  @ApiPropertyOptional({
    type: CourseDatesDto,
    description: 'As quatro juntas. Não altera etapas de projetos já aceitos.',
  })
  @Optional()
  @IsObject({ message: 'Informe as datas da turma.' })
  @ValidateNested()
  @Type(() => CourseDatesDto)
  dates?: CourseDatesDto;
}
