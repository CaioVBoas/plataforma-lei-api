import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { CourseCatalogModule } from '../courseCatalog/courseCatalog.module';
import { MatchmakingModule } from '../matchmaking/matchmaking.module';
import { TriageService } from './triage.service';
import { TriageQueue } from './triageQueue.service';

@Module({
  imports: [AiModule, CourseCatalogModule, MatchmakingModule],
  providers: [TriageService, TriageQueue],
  exports: [TriageQueue],
})
export class TriageModule {}
