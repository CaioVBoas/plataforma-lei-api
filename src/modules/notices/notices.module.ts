import { Global, Module } from '@nestjs/common';
import { NoticeDispatcher } from './noticeDispatcher.service';
import { Notices } from './notices.service';

@Global()
@Module({
  providers: [Notices, NoticeDispatcher],
  exports: [Notices],
})
export class NoticesModule {}
