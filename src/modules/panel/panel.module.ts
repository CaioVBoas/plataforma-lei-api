import { Module } from '@nestjs/common';
import { OrgPanelController, PanelController } from './panel.controller';
import { PanelService } from './panel.service';

@Module({
  controllers: [PanelController, OrgPanelController],
  providers: [PanelService],
})
export class PanelModule {}
