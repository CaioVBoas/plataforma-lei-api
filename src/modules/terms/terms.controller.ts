import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { TERMS_VERSION } from './terms';
import { TermsDto } from './terms.dto';

@ApiTags('terms')
@Controller('terms')
export class TermsController {
  @Get()
  @ApiOperation({
    summary: 'Versão vigente dos termos de uso e da política de privacidade',
  })
  @ApiResponse({ status: 200, type: TermsDto })
  current(): TermsDto {
    return { version: TERMS_VERSION };
  }
}
