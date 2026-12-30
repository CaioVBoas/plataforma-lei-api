import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Min } from 'class-validator';
import { MaxCharacters } from '../../../common/validation/maxCharacters';

export class CreateProposalDto {
  @ApiProperty({
    example: 1,
    description: 'ID da demanda publicada no cardápio',
  })
  @IsInt()
  demandId: number;

  @ApiProperty({
    example: 1,
    description: 'ID da disciplina que vai trabalhar na demanda',
  })
  @IsInt()
  courseId: number;

  @ApiProperty({
    example: 2,
    default: 1,
    required: false,
    description: 'Número de equipes alocadas',
  })
  @IsInt()
  @Min(1)
  @IsOptional()
  teams?: number;

  @ApiProperty({
    required: false,
    maxLength: 600,
    description: 'Recado do docente para a organização',
  })
  @IsString()
  @MaxCharacters(600, { message: 'O recado passa de 600 caracteres.' })
  @IsOptional()
  message?: string;
}
