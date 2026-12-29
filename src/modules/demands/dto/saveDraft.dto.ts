import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { DemandDraftDto } from './demandDraft.dto';

export class SaveDraftDto {
  @ApiProperty({ example: '1', required: false })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiProperty({ type: DemandDraftDto })
  @IsObject({ message: 'Envie o texto da demanda.' })
  @ValidateNested()
  @Type(() => DemandDraftDto)
  draft: DemandDraftDto;
}
