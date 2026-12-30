import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiService } from './ai.service';
import { AI_RUNTIME, createAiRuntime } from './aiRuntime';
import { AiRunsService } from './aiRuns.service';

@Module({
  providers: [
    AiService,
    AiRunsService,
    {
      provide: AI_RUNTIME,
      useFactory: createAiRuntime,
      inject: [ConfigService],
    },
  ],
  exports: [AiService, AiRunsService],
})
export class AiModule {}
