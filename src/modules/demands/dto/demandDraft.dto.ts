import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { ReferenceDto } from './reference.dto';

export class DemandDraftDto {
  @ApiProperty({ example: 'Triagem de encaminhamentos', required: false })
  @IsString()
  @IsOptional()
  title?: string;

  @ApiProperty({ example: 'Atraso na triagem de exames', required: false })
  @IsString()
  @IsOptional()
  problem?: string;

  @ApiProperty({ example: 'Contexto detalhado...', required: false })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({ example: 'Pacientes do SUS', required: false })
  @IsString()
  @IsOptional()
  affectedPublic?: string;

  @ApiProperty({ example: 'Painel funcional web', required: false })
  @IsString()
  @IsOptional()
  expectedOutcome?: string;

  @ApiProperty({ example: ['React', 'Node.js'], required: false })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  skills?: string[];

  @ApiProperty({ example: ['on-site', 'sensitive-data'], required: false })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  constraints?: string[];

  @ApiProperty({ example: 'Quinzenal, quartas-feiras', required: false })
  @IsString()
  @IsOptional()
  meetingCadence?: string;

  @ApiProperty({ example: ['Acesso ao processo de trabalho'], required: false })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  offers?: string[];

  @ApiProperty({ type: [ReferenceDto], required: false })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ReferenceDto)
  @IsOptional()
  references?: ReferenceDto[];
}
