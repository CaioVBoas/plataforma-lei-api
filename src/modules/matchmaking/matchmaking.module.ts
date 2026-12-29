import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CourseCatalogModule } from '../courseCatalog/courseCatalog.module';
import { MatchService } from './match.service';

@Module({
  imports: [AiModule, CourseCatalogModule],
  providers: [MatchService],
  exports: [MatchService],
})
export class MatchmakingModule {}
