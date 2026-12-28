import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CourseCatalogModule } from '../courseCatalog/courseCatalog.module';
import { TriageService } from './triage.service';

@Module({
  imports: [AiModule, CourseCatalogModule],
  providers: [TriageService],
  exports: [TriageService],
})
export class TriageModule {}
