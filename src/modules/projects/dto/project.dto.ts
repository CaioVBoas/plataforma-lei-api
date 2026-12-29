import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NivelCurso } from '@prisma/client';
import type { ProjectSide } from '../projects.stages';
import { ProjectStage } from '../projects.stages';
import { Adoption, MilestoneStep } from '../projects.steps';

export class ProjectCourseDto {
  @ApiProperty() id: number;
  @ApiProperty() professorId: number;
  @ApiProperty() name: string;
  @ApiProperty() code: string;
  @ApiProperty({ example: '2026.2' }) semester: string;
  @ApiProperty() enrolledStudents: number;
  @ApiProperty() teamSize: number;
  @ApiProperty({ enum: NivelCurso }) expectedLevel: NivelCurso;
  @ApiProperty({ type: String, nullable: true }) syllabus: string | null;
  @ApiProperty() acceptsDemands: boolean;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class ProjectDemandDto {
  @ApiProperty() id: number;
  @ApiProperty() title: string;
  @ApiProperty() partnerId: number;
  @ApiProperty({ enum: NivelCurso }) level: NivelCurso;
}

export class ProjectMilestoneDto {
  @ApiProperty() id: number;
  @ApiProperty() projectId: number;
  @ApiProperty({ enum: MilestoneStep }) step: MilestoneStep;
  @ApiProperty() dueAt: Date;
  @ApiProperty({ type: Date, nullable: true }) doneAt: Date | null;
  @ApiProperty({ type: String, nullable: true }) note: string | null;
}

export class ProposalSectionDto {
  @ApiProperty() id: number;
  @ApiProperty() projectId: number;
  @ApiProperty() title: string;
  @ApiProperty() limit: number;
  @ApiProperty() text: string;
  @ApiProperty() order: number;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class WorkloadDto {
  @ApiProperty() id: number;
  @ApiProperty() projectId: number;
  @ApiProperty() activity: string;
  @ApiProperty() hours: number;
  @ApiProperty() participants: string;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

/** Proposta ou projeto, como o docente vê. */
export class ProjectDto {
  @ApiProperty() id: number;
  @ApiProperty() demandId: number;
  @ApiProperty() courseId: number;
  @ApiProperty({ enum: ProjectStage }) stage: ProjectStage;
  @ApiProperty() title: string;
  @ApiPropertyOptional() message?: string;
  @ApiProperty({ type: String, nullable: true })
  agreedDeliverable: string | null;
  @ApiProperty({ type: String, nullable: true }) scope: string | null;
  @ApiProperty() panelVersion: number;
  @ApiProperty() teams: number;
  @ApiProperty({ type: String, nullable: true }) sigaaCode: string | null;
  @ApiProperty({ type: String, nullable: true }) outcomeSummary: string | null;
  @ApiProperty({ enum: Adoption, nullable: true })
  outcomeAdoption: Adoption | null;
  @ApiPropertyOptional({ format: 'date-time' }) deliveryConfirmedAt?: string;
  @ApiPropertyOptional({
    description: 'Comentário da organização ao confirmar a entrega',
  })
  deliveryComment?: string;
  @ApiProperty({ type: Date, nullable: true }) startDate: Date | null;
  @ApiProperty({ type: Date, nullable: true }) endDate: Date | null;
  @ApiPropertyOptional({ format: 'date-time' }) endedAt?: string;
  @ApiPropertyOptional({ enum: ['teacher', 'organization'] })
  endedBy?: ProjectSide;
  @ApiPropertyOptional() endReason?: string;
  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'Presente quando a turma ficou sem docente. O `stage` continua `registered`.',
  })
  pausedAt?: string;
  @ApiPropertyOptional({
    enum: [true],
    description:
      'Presente só quando a organização excluiu a conta, em qualquer estágio.',
  })
  organizationDeparted?: true;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
  @ApiProperty() course: ProjectCourseDto;
  @ApiProperty() demand: ProjectDemandDto;
  @ApiProperty({ type: [ProjectMilestoneDto] })
  milestones: ProjectMilestoneDto[];
  @ApiProperty({ type: [ProposalSectionDto] })
  proposalSections: ProposalSectionDto[];
  @ApiProperty({ type: [WorkloadDto] }) workloads: WorkloadDto[];
}
