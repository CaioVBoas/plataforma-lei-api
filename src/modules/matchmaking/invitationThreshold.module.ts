import { Global, Module } from '@nestjs/common';
import { InvitationThreshold } from './invitationThreshold';

@Global()
@Module({
  providers: [InvitationThreshold],
  exports: [InvitationThreshold],
})
export class InvitationThresholdModule {}
