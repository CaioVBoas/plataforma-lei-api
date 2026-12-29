import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiService } from './ai.service';
import { AI_RUNTIME, createAiRuntime } from './aiRuntime';
import { AiRunsService } from './aiRuns.service';
import { AiQuota } from './aiQuota';

@Module({
  providers: [
    AiService,
    AiRunsService,
    AiQuota,
    {
      provide: AI_RUNTIME,
      useFactory: createAiRuntime,
      inject: [ConfigService],
    },
  ],
  exports: [AiService, AiRunsService, AiQuota],
})
export class AiModule {}
