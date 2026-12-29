import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { MaxCharacters } from '../../../common/validation/maxCharacters';
import { PANEL_TEXT_LIMIT } from '../../projects/projects.rules';

const DAY_MESSAGE = 'Informe uma data válida, no formato AAAA-MM-DD.';

function IsOptionalDay(description: string): PropertyDecorator {
  return applyDecorators(
    ApiProperty({ required: false, example: '2026-10-09', description }),
    IsOptional(),
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message: DAY_MESSAGE }),
    IsISO8601({ strict: true }, { message: DAY_MESSAGE }),
  );
}

export class UpdatePanelCalendarDto {
  @IsOptionalDay('Início dos trabalhos (etapa `kickoff`)')
  kickoff?: string;

  @IsOptionalDay('Entrega parcial (etapa `midterm`)')
  midterm?: string;

  @IsOptionalDay('Entrega final (etapa `final`)')
  final?: string;
}

export class UpdatePanelDto {
  @ApiProperty({
    example: 1,
    description: 'A `version` do painel que a pessoa estava editando',
  })
  @IsInt()
  @Min(1)
  version: number;

  @ApiProperty({ required: false, maxLength: PANEL_TEXT_LIMIT })
  @IsString()
  @MaxCharacters(PANEL_TEXT_LIMIT, {
    message: `O escopo passa de ${PANEL_TEXT_LIMIT} caracteres.`,
  })
  @IsOptional()
  scope?: string;

  @ApiProperty({ required: false, maxLength: PANEL_TEXT_LIMIT })
  @IsString()
  @MaxCharacters(PANEL_TEXT_LIMIT, {
    message: `Os entregáveis passam de ${PANEL_TEXT_LIMIT} caracteres.`,
  })
  @IsOptional()
  deliverables?: string;

  @ApiProperty({ required: false, type: UpdatePanelCalendarDto })
  @IsObject()
  @ValidateNested()
  @Type(() => UpdatePanelCalendarDto)
  @IsOptional()
  calendar?: UpdatePanelCalendarDto;
}
