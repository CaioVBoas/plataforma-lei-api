import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { TechnicalTextService } from './technicalText.service';
import { TechnicalTextQueue } from './technicalTextQueue.service';

@Module({
  imports: [AiModule],
  providers: [TechnicalTextService, TechnicalTextQueue],
  exports: [TechnicalTextQueue],
})
export class TechnicalTextModule {}
