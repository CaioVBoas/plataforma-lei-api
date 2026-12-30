import { Module } from '@nestjs/common';
import { MatchmakingModule } from '../matchmaking/matchmaking.module';
import { OrgPortalController } from './orgPortal.controller';
import { OrgPortalService } from './orgPortal.service';

@Module({
  imports: [MatchmakingModule],
  controllers: [OrgPortalController],
  providers: [OrgPortalService],
})
export class OrgPortalModule {}
