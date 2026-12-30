import { ApiProperty } from '@nestjs/swagger';
import type { ProjectSide } from '../../projects/projects.stages';
import { PANEL_FIELDS, type PanelField } from '../panel.rules';

export class PanelCalendarDto {
  @ApiProperty({ example: '2026-08-31' })
  kickoff: string;

  @ApiProperty({ example: '2026-10-09' })
  midterm: string;

  @ApiProperty({ example: '2026-11-27' })
  final: string;
}

export class PanelRequestDto {
  @ApiProperty({ example: '1' })
  id: string;

  @ApiProperty()
  text: string;

  @ApiProperty({ example: '2026-09-01T13:00:00.000Z' })
  createdAt: string;

  @ApiProperty({
    required: false,
    description: 'Ausente enquanto o pedido está em aberto',
  })
  resolvedAt?: string;
}

export class PanelChangeDto {
  @ApiProperty({ example: '1' })
  id: string;

  @ApiProperty({ example: '2026-09-01T13:00:00.000Z' })
  at: string;

  @ApiProperty({ enum: ['teacher', 'organization'] })
  side: ProjectSide;

  @ApiProperty({ enum: PANEL_FIELDS })
  field: PanelField;

  @ApiProperty({ description: 'Texto, ou dia em `YYYY-MM-DD`' })
  before: string;

  @ApiProperty()
  after: string;
}

/** O mesmo corpo para o docente e para a organização. */
export class PanelDto {
  @ApiProperty({
    example: 1,
    description: 'Sobe a cada mudança de escopo, entregáveis ou datas',
  })
  version: number;

  @ApiProperty({ description: '`false` depois do registro no SIGAA' })
  editable: boolean;

  @ApiProperty()
  scope: string;

  @ApiProperty()
  deliverables: string;

  @ApiProperty({ type: PanelCalendarDto })
  calendar: PanelCalendarDto;

  @ApiProperty({ type: [PanelRequestDto], description: 'Mais novo primeiro' })
  requests: PanelRequestDto[];

  @ApiProperty({ type: [PanelChangeDto], description: 'Mais novo primeiro' })
  history: PanelChangeDto[];
}
