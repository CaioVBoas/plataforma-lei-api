import { ApiProperty } from '@nestjs/swagger';
import { PROGRAMS, Program } from '../courseCatalog.import';

export class CatalogOptionDto {
  @ApiProperty({ example: 'banco-de-dados' })
  key: string;

  @ApiProperty({ example: 'IF682', nullable: true, type: String })
  code: string | null;

  @ApiProperty({ example: 'Banco de Dados' })
  name: string;

  @ApiProperty({ enum: PROGRAMS, isArray: true, example: ['CC', 'SI'] })
  programs: Program[];
}
