import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/currentUser.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../auth/guards/jwtAuth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CompleteMilestoneDto } from './dto/completeMilestone.dto';
import { CreateProposalDto } from './dto/createProposal.dto';
import { EndReasonDto } from './dto/endReason.dto';
import { ProjectDto } from './dto/project.dto';
import { UpdatePlanDto } from './dto/updatePlan.dto';
import { UpdateTeamsDto } from './dto/updateTeams.dto';
import { ProjectsService } from './projects.service';
import { MilestoneStep } from './projects.steps';

type AuthUser = { userId: string };

@ApiTags('projects')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.PROFESSOR)
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  @Post('proposals')
  @ApiOperation({
    summary: 'Propor uma turma para a demanda',
    description:
      'Cria o projeto com `stage: "sent"`, sem etapas nem plano: eles nascem quando a organização aceita.',
  })
  @ApiResponse({
    status: 201,
    description: 'Proposta enviada à organização',
    type: ProjectDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Demanda ou disciplina inexistente',
  })
  @ApiResponse({
    status: 422,
    description:
      'Organização sem lugar, turma já recusada ou com proposta em aberto nesta demanda, prazo encerrado, nível acima da turma ou equipes demais',
  })
  propose(@CurrentUser() user: AuthUser, @Body() dto: CreateProposalDto) {
    return this.projectsService.propose(user.userId, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Listar as propostas e os projetos do docente',
    description:
      '`stage`: `sent`, `negotiating`, `registered`, `refused` ou `withdrawn`. Recusadas e desistidas continuam na lista, com `endedAt`, `endedBy` e `endReason`. `organizationDeparted: true` só aparece quando a organização excluiu a conta.',
  })
  @ApiResponse({ status: 200, type: [ProjectDto] })
  findAll(@CurrentUser() user: AuthUser) {
    return this.projectsService.findAll(user.userId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Workspace do projeto: etapas e seções do plano' })
  @ApiResponse({ status: 200, type: ProjectDto })
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.projectsService.findOne(user.userId, id);
  }

  @Patch(':id/plan')
  @ApiOperation({ summary: 'Editar o texto do plano SIGAA' })
  @ApiResponse({ status: 200, type: ProjectDto })
  @ApiResponse({
    status: 422,
    description: 'Proposta ainda não aceita ou plano bloqueado após o SIGAA',
  })
  updatePlan(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePlanDto,
  ) {
    return this.projectsService.updatePlan(user.userId, id, dto);
  }

  @Patch(':id/teams')
  @ApiOperation({ summary: 'Ajustar as equipes alocadas na turma' })
  @ApiResponse({ status: 200, type: ProjectDto })
  updateTeams(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateTeamsDto,
  ) {
    return this.projectsService.updateTeams(user.userId, id, dto);
  }

  @Patch(':id/milestones/:step')
  @ApiOperation({
    summary: 'Concluir uma etapa (sequencial)',
    description:
      'Concluir `sigaa` registra o projeto (`stage: "registered"`), trava o plano e impede a desistência dos dois lados.',
  })
  @ApiResponse({ status: 200, type: ProjectDto })
  @ApiResponse({
    status: 422,
    description: 'Proposta não aceita, etapa fora de ordem ou dados faltando',
  })
  completeMilestone(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('step', new ParseEnumPipe(MilestoneStep)) step: MilestoneStep,
    @Body() dto: CompleteMilestoneDto,
  ) {
    return this.projectsService.completeMilestone(user.userId, id, step, dto);
  }

  @Delete(':id/withdraw')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Desistir da proposta ou do projeto, antes do SIGAA',
  })
  @ApiResponse({
    status: 204,
    description: 'Desistência registrada; o lugar da turma fica livre',
  })
  @ApiResponse({
    status: 422,
    description: 'Projeto já registrado no SIGAA ou proposta já encerrada',
  })
  withdraw(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EndReasonDto,
  ) {
    return this.projectsService.withdraw(user.userId, id, dto?.reason);
  }
}
