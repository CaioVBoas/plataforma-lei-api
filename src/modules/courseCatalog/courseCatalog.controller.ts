import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CourseCatalogService } from './courseCatalog.service';
import { CatalogOptionDto } from './dto/catalogOption.dto';

/** Pública: o cadastro do docente lê as cadeiras antes de existir conta. */
@ApiTags('course-catalog')
@Controller('course-catalog')
export class CourseCatalogController {
  constructor(private readonly courseCatalog: CourseCatalogService) {}

  @Get('options')
  @ApiOperation({
    summary: 'Cadeiras do catálogo para o docente escolher no cadastro',
  })
  @ApiResponse({ status: 200, type: [CatalogOptionDto] })
  options(): Promise<CatalogOptionDto[]> {
    return this.courseCatalog.options();
  }
}
