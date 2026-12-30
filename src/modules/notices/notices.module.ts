import { Global, Module } from '@nestjs/common';
import { InvitationThresholdModule } from '../matchmaking/invitationThreshold.module';
import { NoticeDispatcher } from './noticeDispatcher.service';
import { Notices } from './notices.service';

@Global()
@Module({
  imports: [InvitationThresholdModule],
  providers: [Notices, NoticeDispatcher],
  exports: [Notices],
})
export class NoticesModule {}
