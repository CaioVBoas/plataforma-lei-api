import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PapelUsuario } from '@prisma/client';
import { Role } from '../../../common/enums/role.enum';
import { PrismaService } from '../../../database/prisma.service';
import { JwtStrategy } from './jwt.strategy';

describe('JwtStrategy', () => {
  const findUnique = jest.fn();
  const strategy = new JwtStrategy(
    { get: () => 'segredo-de-teste' } as unknown as ConfigService,
    { user: { findUnique } } as unknown as PrismaService,
  );
  const payload = { sub: '4', email: 'paola.accioly@ufpe.br' };

  it('aceita o token de uma conta ativa', async () => {
    findUnique.mockResolvedValue({
      email: payload.email,
      role: PapelUsuario.DOCENTE,
    });

    await expect(strategy.validate(payload)).resolves.toEqual({
      userId: '4',
      email: payload.email,
      role: Role.PROFESSOR,
    });
  });

  it.each([
    ['apagada', null],
    [
      'anonimizada',
      { email: 'b1f0@deleted.local', role: PapelUsuario.DOCENTE },
    ],
  ])('recusa o token de uma conta %s', async (_, user) => {
    findUnique.mockResolvedValue(user);

    await expect(strategy.validate(payload)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
