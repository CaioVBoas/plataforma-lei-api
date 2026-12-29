import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { toRole } from '../../../common/mappers/role.mapper';
import { parseUserId } from '../../../common/utils/parseUserId';
import { PrismaService } from '../../../database/prisma.service';
import { getJwtSecret } from '../jwt-secret';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: getJwtSecret(config),
    });
  }

  /**
   * O token vale por um dia, mas a conta pode ser excluída antes. A conta
   * anonimizada mantém o id e troca o e-mail, por isso os dois são conferidos.
   * A situação do cadastro vem do banco a cada pedido, nunca do token: a
   * aprovação tem efeito na hora, sem novo login.
   */
  async validate(payload: { sub: string; email: string }) {
    const user = await this.prisma.user.findUnique({
      where: { id: parseUserId(payload.sub) },
      select: {
        email: true,
        role: true,
        professor: { select: { signupStatus: true } },
      },
    });
    if (!user || user.email !== payload.email) {
      throw new UnauthorizedException();
    }
    return {
      userId: payload.sub,
      email: user.email,
      role: toRole(user.role),
      signupStatus: user.professor?.signupStatus,
    };
  }
}
