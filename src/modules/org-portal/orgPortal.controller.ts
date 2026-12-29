import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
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
import { EndReasonDto } from '../projects/dto/endReason.dto';
import { ConfirmDeliveryDto } from './dto/confirmDelivery.dto';
import { OrgPortalService } from './orgPortal.service';

@ApiTags('org-portal')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ORGANIZATION)
@Controller('org-portal')
export class OrgPortalController {
  constructor(private readonly orgPortalService: OrgPortalService) {}

  @Get('projects')
  @ApiOperation({
    summary: 'Projetos das demandas da organização',
    description:
      'Só turmas aceitas (`stage`: `negotiating` ou `registered`). As propostas esperando resposta ficam em `proposals`, em `GET /org-portal/demands`. `pausedAt` marca o projeto cuja turma ficou sem docente.',
  })
  findAll(@CurrentUser() user: { userId: string }) {
    return this.orgPortalService.findAll(user.userId);
  }

  @Get('projects/:id')
  @ApiOperation({
    summary: 'Acompanhamento do projeto (sem anotações internas do docente)',
  })
  findOne(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.orgPortalService.findOne(user.userId, id);
  }

  @Post('proposals/:id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Aceitar a turma: a proposta entra em negociação',
    description:
      'Cria etapas, plano e carga horária e passa a contar no limite de turmas.',
  })
  @ApiResponse({ status: 200, description: 'Projeto em negociação' })
  @ApiResponse({
    status: 422,
    description:
      'Limite de turmas atingido (a proposta continua `sent`), prazo do semestre encerrado ou proposta já respondida',
  })
  accept(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.orgPortalService.accept(user.userId, id);
  }

  @Post('proposals/:id/refuse')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recusar a turma',
    description: 'A mesma turma não pode propor de novo para esta demanda.',
  })
  @ApiResponse({ status: 200, description: 'Proposta recusada' })
  @ApiResponse({ status: 422, description: 'Proposta já respondida' })
  refuse(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EndReasonDto,
  ) {
    return this.orgPortalService.refuse(user.userId, id, dto?.reason);
  }

  @Post('projects/:id/withdraw')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Desistir do projeto em negociação, antes do SIGAA',
  })
  @ApiResponse({
    status: 200,
    description: 'Desistência registrada; o lugar da turma fica livre',
  })
  @ApiResponse({
    status: 422,
    description:
      'Proposta ainda sem resposta (use a recusa), já encerrada ou registrada no SIGAA',
  })
  withdraw(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EndReasonDto,
  ) {
    return this.orgPortalService.withdraw(user.userId, id, dto?.reason);
  }

  @Post('projects/:id/confirm-delivery')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirmar a entrega de um projeto encerrado',
    description:
      'Opcional e uma vez só. O histórico público mostra que a entrega foi confirmada; o comentário só aparece para a organização e os docentes da turma.',
  })
  @ApiResponse({
    status: 200,
    description: 'Projeto com `deliveryConfirmedAt` e `deliveryComment`',
  })
  @ApiResponse({
    status: 404,
    description: 'Projeto de outra organização ou sem turma aceita',
  })
  @ApiResponse({
    status: 422,
    description: 'Projeto ainda não encerrado ou entrega já confirmada',
  })
  confirmDelivery(
    @CurrentUser() user: { userId: string },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ConfirmDeliveryDto,
  ) {
    return this.orgPortalService.confirmDelivery(user.userId, id, dto?.comment);
  }
}
