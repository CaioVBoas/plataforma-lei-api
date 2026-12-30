import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SituacaoCadastro } from '@prisma/client';
import { ALLOW_PENDING_PROFESSOR_KEY } from '../../../common/decorators/allowPendingProfessor.decorator';
import { ROLES_KEY } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';

interface RequestWithUser {
  user?: {
    userId: string;
    email: string;
    role: Role;
    signupStatus?: SituacaoCadastro;
  };
}

const PENDING_PROFESSOR_MESSAGE = 'Seu cadastro ainda não foi validado.';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles) {
      return true;
    }

    const { user } = context.switchToHttp().getRequest<RequestWithUser>();
    if (!user || !user.role) {
      throw new ForbiddenException('Acesso negado.');
    }
    if (!requiredRoles.includes(user.role)) {
      return false;
    }

    // Padrão: docente que não foi aprovado fica de fora. Só as rotas marcadas
    // com @AllowPendingProfessor() atendem a ele.
    if (
      user.role === Role.PROFESSOR &&
      user.signupStatus !== SituacaoCadastro.APROVADO
    ) {
      if (this.allowsPendingProfessor(context)) {
        return true;
      }
      throw new ForbiddenException(PENDING_PROFESSOR_MESSAGE);
    }

    return true;
  }

  private allowsPendingProfessor(context: ExecutionContext): boolean {
    return (
      this.reflector.getAllAndOverride<boolean | undefined>(
        ALLOW_PENDING_PROFESSOR_KEY,
        [context.getHandler(), context.getClass()],
      ) === true
    );
  }
}
