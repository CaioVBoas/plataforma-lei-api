import { ApiProperty } from '@nestjs/swagger';
import { TERMS_VERSION } from './terms';

export class TermsDto {
  @ApiProperty({ example: TERMS_VERSION })
  version: string;
}
