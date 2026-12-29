import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CourseCatalogModule } from '../courseCatalog/courseCatalog.module';
import { MatchService } from './match.service';
import { MatchQueue } from './matchQueue.service';

@Module({
  imports: [AiModule, CourseCatalogModule],
  providers: [MatchService, MatchQueue],
  exports: [MatchQueue],
})
export class MatchmakingModule {}
