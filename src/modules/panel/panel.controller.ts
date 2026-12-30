import {
  applyDecorators,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import { ParteProjeto } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/currentUser.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { JwtAuthGuard } from '../auth/guards/jwtAuth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CreatePanelRequestDto } from './dto/createPanelRequest.dto';
import { PanelDto } from './dto/panel.dto';
import { UpdatePanelDto } from './dto/updatePanel.dto';
import { PanelService } from './panel.service';

type AuthUser = { userId: string };

const ApiReadPanel = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Painel da proposta: escopo, entregáveis, datas e histórico',
      description:
        'Existe a partir do aceite. Depois do registro no SIGAA continua disponível, com `editable: false`.',
    }),
    ApiResponse({ status: 200, type: PanelDto }),
    ApiResponse({
      status: 404,
      description: 'Projeto de outra pessoa, sem aceite ou encerrado',
    }),
  );

const ApiUpdatePanel = () =>
  applyDecorators(
    ApiOperation({
      summary: 'Editar o painel da proposta',
      description:
        'Mande `version` e só os campos alterados. O prazo do SIGAA não é editável. Salvar sem mudança não cria histórico.',
    }),
    ApiResponse({ status: 200, type: PanelDto }),
    ApiResponse({
      status: 409,
      description:
        'O outro lado salvou antes (`code: "PANEL_OUTDATED"`). Nada foi gravado: leia o painel de novo',
    }),
    ApiResponse({
      status: 422,
      description:
        'Já registrado no SIGAA, etapa concluída ou datas fora de ordem ou do semestre',
    }),
  );

@ApiTags('projects')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.PROFESSOR)
@Controller('projects/:id/panel')
export class PanelController {
  constructor(private readonly panelService: PanelService) {}

  @Get()
  @ApiReadPanel()
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.panelService.findOne(ParteProjeto.DOCENTE, user.userId, id);
  }

  @Patch()
  @ApiUpdatePanel()
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePanelDto,
  ) {
    return this.panelService.update(ParteProjeto.DOCENTE, user.userId, id, dto);
  }

  @Post('requests/:requestId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Marcar um pedido de ajuste como resolvido',
    description: 'Repetir a chamada não muda nada. Não altera `version`.',
  })
  @ApiResponse({ status: 200, type: PanelDto })
  @ApiResponse({ status: 422, description: 'Já registrado no SIGAA' })
  resolveRequest(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Param('requestId', ParseIntPipe) requestId: number,
  ) {
    return this.panelService.resolveRequest(user.userId, id, requestId);
  }
}

@ApiTags('org-portal')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ORGANIZATION)
@Controller('org-portal/projects/:id/panel')
export class OrgPanelController {
  constructor(private readonly panelService: PanelService) {}

  @Get()
  @ApiReadPanel()
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.panelService.findOne(ParteProjeto.ORGANIZACAO, user.userId, id);
  }

  @Patch()
  @ApiUpdatePanel()
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePanelDto,
  ) {
    return this.panelService.update(
      ParteProjeto.ORGANIZACAO,
      user.userId,
      id,
      dto,
    );
  }

  @Post('requests')
  @ApiOperation({
    summary: 'Pedir um ajuste ao docente',
    description:
      'Quantas vezes for preciso, antes do registro no SIGAA. Pedido em aberto não impede o registro. Não altera `version`.',
  })
  @ApiResponse({ status: 201, type: PanelDto })
  @ApiResponse({ status: 422, description: 'Já registrado no SIGAA' })
  createRequest(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CreatePanelRequestDto,
  ) {
    return this.panelService.createRequest(user.userId, id, dto.text);
  }
}
