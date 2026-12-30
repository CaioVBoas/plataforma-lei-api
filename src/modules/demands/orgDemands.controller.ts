import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwtAuth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import { CurrentUser } from '../../common/decorators/currentUser.decorator';
import { OrgDemandsService } from './orgDemands.service';
import { SaveDraftDto } from './dto/saveDraft.dto';
import { SubmitDemandDto } from './dto/submitDemand.dto';
import { TriageAnswerDto } from './dto/triageAnswer.dto';
import { AnswerQuestionDto } from './dto/answerQuestion.dto';

@ApiTags('org-portal-demands')
@Controller('org-portal/demands')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.ORGANIZATION)
@ApiBearerAuth()
export class OrgDemandsController {
  constructor(private readonly orgDemandsService: OrgDemandsService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar resumo das demandas da organização parceira',
    description:
      'Cada demanda traz `projects` e `projectIds`, do mais recente ao mais antigo, com os encerrados. `stage` é `in-project` enquanto houver turma trabalhando nela. `proposals` são as propostas esperando resposta, sem o contato do docente, e `onMenu` diz se a demanda ainda recebe propostas.',
  })
  async getDemands(@CurrentUser() user: { userId: string }) {
    return this.orgDemandsService.listDemands(user.userId);
  }

  @Get('questions')
  @ApiOperation({
    summary: 'Listar demandas com perguntas da organização parceira',
  })
  async getQuestions(@CurrentUser() user: { userId: string }) {
    return this.orgDemandsService.listQuestionDemands(user.userId);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Obter detalhe da demanda da organização parceira',
    description:
      'Demanda publicada traz todos os seus projetos em `projects`, as propostas esperando resposta em `proposals` e `onMenu`.',
  })
  async getDemand(
    @CurrentUser() user: { userId: string },
    @Param('id') id: string,
  ) {
    return this.orgDemandsService.getDemand(user.userId, id);
  }

  @Post('draft')
  @ApiOperation({
    summary: 'Criar ou atualizar rascunho de demanda',
    description:
      'Só `description` é obrigatória. Campo ausente não apaga o que está gravado.',
  })
  @ApiResponse({ status: 201, description: 'Rascunho gravado' })
  @ApiResponse({
    status: 400,
    description: 'Texto inválido, ou demanda que não pode mais mudar',
  })
  @ApiResponse({ status: 404, description: 'Demanda não encontrada' })
  async saveDraft(
    @CurrentUser() user: { userId: string },
    @Body() dto: SaveDraftDto,
  ) {
    return this.orgDemandsService.saveDraft(user.userId, dto);
  }

  @Post('submit')
  @ApiOperation({
    summary: 'Enviar demanda para triagem',
    description:
      'Exige `description`, `affectedPublic`, `expectedOutcome`, ao menos um item em `offers` e `consent: true`, que fica gravado com data e versão do texto. Responde na hora com `stage: in-review`; a triagem roda depois e publica, pergunta ou devolve. A organização precisa ter o limite de turmas definido. Repetir em até 10 minutos o envio de uma demanda nova, com as mesmas respostas, devolve a que já existe.',
  })
  @ApiResponse({ status: 201, description: 'Demanda enviada' })
  @ApiResponse({
    status: 400,
    description: 'Falta resposta, texto inválido ou demanda já enviada',
  })
  @ApiResponse({ status: 404, description: 'Demanda não encontrada' })
  @ApiResponse({
    status: 422,
    description: 'Organização ainda sem limite de turmas. Nada é gravado',
  })
  async submitForReview(
    @CurrentUser() user: { userId: string },
    @Body() dto: SubmitDemandDto,
  ) {
    return this.orgDemandsService.submitForReview(user.userId, dto);
  }

  @Post(':id/triage-answer')
  @ApiOperation({
    summary: 'Responder a pergunta da triagem e reenviar',
    description:
      'Só para demanda devolvida com `review.kind` igual a `question`. Exige `consent: true`.',
  })
  @ApiResponse({ status: 201, description: 'Resposta guardada e reenviada' })
  @ApiResponse({
    status: 400,
    description: 'Resposta vazia ou longa, ou não há pergunta esperando',
  })
  @ApiResponse({ status: 404, description: 'Demanda não encontrada' })
  async answerTriage(
    @CurrentUser() user: { userId: string },
    @Param('id') id: string,
    @Body() dto: TriageAnswerDto,
  ) {
    return this.orgDemandsService.answerTriage(user.userId, id, dto.answer);
  }

  @Delete('draft/:id')
  @ApiOperation({ summary: 'Excluir rascunho de demanda' })
  async deleteDraft(
    @CurrentUser() user: { userId: string },
    @Param('id') id: string,
  ) {
    return this.orgDemandsService.deleteDraft(user.userId, id);
  }

  @Post(':demandId/questions/:questionId/answer')
  @ApiOperation({ summary: 'Responder pergunta de um docente' })
  async answerQuestion(
    @CurrentUser() user: { userId: string },
    @Param('demandId') demandId: string,
    @Param('questionId') questionId: string,
    @Body() dto: AnswerQuestionDto,
  ) {
    return this.orgDemandsService.answerQuestion(
      user.userId,
      demandId,
      questionId,
      dto.text,
    );
  }
}
