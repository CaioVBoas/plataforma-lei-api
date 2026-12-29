import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/currentUser.decorator';
import { AllowPendingProfessor } from '../../common/decorators/allowPendingProfessor.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { Role } from '../../common/enums/role.enum';
import {
  ChangePasswordDto,
  DeleteAccountDto,
} from '../auth/dto/accessAccount.dto';
import { JwtAuthGuard } from '../auth/guards/jwtAuth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AccountService } from './account.service';
import { AccountDto } from './dto/account.dto';
import { UpdateAccountDto } from './dto/updateAccount.dto';
import { UpdateCoursesDto } from './dto/updateCourses.dto';

@ApiTags('account')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.PROFESSOR)
@ApiResponse({
  status: 401,
  description: 'Token ausente, inválido ou expirado',
})
@ApiResponse({ status: 403, description: 'Apenas docentes' })
@Controller('account')
export class AccountController {
  constructor(private readonly accountService: AccountService) {}

  @Get('me')
  @AllowPendingProfessor()
  @ApiOperation({
    summary: 'Dados cadastrais e situação do cadastro do docente autenticado',
  })
  @ApiResponse({ status: 200, type: AccountDto })
  get(@CurrentUser() user: { userId: string }): Promise<AccountDto> {
    return this.accountService.get(user.userId);
  }

  @Patch('me')
  @AllowPendingProfessor()
  @ApiOperation({
    summary: 'Atualizar dados cadastrais do docente',
    description:
      'Atualização parcial. `photo` vazio remove a foto. O e-mail não muda por aqui.',
  })
  @ApiResponse({ status: 200, type: AccountDto })
  @ApiResponse({ status: 400, description: 'Dados inválidos' })
  update(
    @CurrentUser() user: { userId: string },
    @Body() dto: UpdateAccountDto,
  ): Promise<AccountDto> {
    return this.accountService.update(user.userId, dto);
  }

  @Put('me/courses')
  @AllowPendingProfessor()
  @ApiOperation({
    summary: 'Trocar a escolha de cadeiras do docente',
    description:
      'Lista completa. Cadeira aprovada fica mesmo fora dela; cadeira nova ou corrigida volta para análise.',
  })
  @ApiResponse({ status: 200, type: AccountDto })
  @ApiResponse({
    status: 400,
    description:
      'Cadeira fora do catálogo, repetida, ou total com as aprovadas acima de 40',
  })
  updateCourses(
    @CurrentUser() user: { userId: string },
    @Body() dto: UpdateCoursesDto,
  ): Promise<AccountDto> {
    return this.accountService.updateCourses(user.userId, dto);
  }

  @Post('me/password')
  @AllowPendingProfessor()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Trocar senha do docente autenticado' })
  @ApiResponse({ status: 204, description: 'Senha atualizada' })
  changePassword(
    @CurrentUser() user: { userId: string },
    @Body() dto: ChangePasswordDto,
  ): Promise<void> {
    return this.accountService.changePassword(user.userId, dto);
  }

  @Post('me/delete')
  @AllowPendingProfessor()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Excluir conta do docente autenticado',
    description:
      'Apaga os dados pessoais. Projetos no SIGAA, turmas com co-docente e perguntas respondidas ficam, sem identificar o docente.',
  })
  @ApiResponse({ status: 204, description: 'Conta excluída' })
  deleteAccount(
    @CurrentUser() user: { userId: string },
    @Body() dto: DeleteAccountDto,
  ): Promise<void> {
    return this.accountService.deleteAccount(user.userId, dto);
  }
}
