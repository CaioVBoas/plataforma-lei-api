import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { COURSE_LEVELS } from '../../../common/mappers/courseLevel.mapper';
import type { CourseLevel } from '../../../common/mappers/courseLevel.mapper';
import { CourseDatesDto } from './courseDates.dto';

export class CoTeacherDto {
  @ApiProperty({ example: 'colega@cin.ufpe.br' })
  email: string;

  @ApiPropertyOptional({ example: 'Fulano de Tal' })
  name?: string;
}

export class DisciplineDto {
  @ApiProperty({ example: '1' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({
    example: 'IF1234',
    description: 'Vazio quando a cadeira não tem código.',
  })
  code: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Cadeira do catálogo; nula nas turmas antigas.',
  })
  courseKey: string | null;

  @ApiProperty({
    type: CourseDatesDto,
    nullable: true,
    description:
      'Datas que valem para a turma (as dela ou as do calendário); nulo se faltar alguma.',
  })
  dates: CourseDatesDto | null;

  @ApiProperty({ example: '2026.2' })
  semester: string;

  @ApiProperty({ enum: COURSE_LEVELS })
  level: CourseLevel;

  @ApiProperty()
  students: number;

  @ApiProperty()
  teamSize: number;

  @ApiProperty({ type: [String], description: 'Nomes das competências.' })
  skills: string[];

  @ApiProperty({ type: [CoTeacherDto] })
  coTeachers: CoTeacherDto[];

  @ApiProperty({
    description: 'Projetos da turma em aberto (sem encerramento concluído).',
  })
  activeProjects: number;

  @ApiProperty({ description: 'A disciplina é do semestre letivo corrente.' })
  isCurrent: boolean;
}
