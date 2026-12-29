import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { TechnicalTextService } from './technicalText.service';

@Module({
  imports: [AiModule],
  providers: [TechnicalTextService],
  exports: [TechnicalTextService],
})
export class TechnicalTextModule {}
