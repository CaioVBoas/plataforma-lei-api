import { Module } from '@nestjs/common';
import { CourseCatalogController } from './courseCatalog.controller';
import { CourseCatalogService } from './courseCatalog.service';

@Module({
  controllers: [CourseCatalogController],
  providers: [CourseCatalogService],
  exports: [CourseCatalogService],
})
export class CourseCatalogModule {}
