import { Module } from '@nestjs/common';
import { CourseCatalogService } from './courseCatalog.service';

@Module({
  providers: [CourseCatalogService],
  exports: [CourseCatalogService],
})
export class CourseCatalogModule {}
