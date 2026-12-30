import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { TechnicalTextModule } from '../technicalText/technicalText.module';
import { TriageModule } from '../triage/triage.module';
import { DemandsController } from './demands.controller';
import { DemandsService } from './demands.service';
import { OrgDemandsController } from './orgDemands.controller';
import { OrgDemandsService } from './orgDemands.service';

@Module({
  imports: [PrismaModule, TriageModule, TechnicalTextModule],
  controllers: [DemandsController, OrgDemandsController],
  providers: [DemandsService, OrgDemandsService],
  exports: [DemandsService, OrgDemandsService],
})
export class DemandsModule {}
