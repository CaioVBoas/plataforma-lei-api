import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SituacaoCadastro } from '@prisma/client';
import { AllowPendingProfessor } from '../../../common/decorators/allowPendingProfessor.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { Role } from '../../../common/enums/role.enum';
import { RolesGuard } from './roles.guard';

class SampleController {
  @Roles(Role.PROFESSOR)
  portal() {}

  @Roles(Role.PROFESSOR)
  @AllowPendingProfessor()
  account() {}

  @Roles(Role.ORGANIZATION)
  orgPortal() {}

  open() {}
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  const contextFor = (
    handler: keyof SampleController,
    user?: {
      userId: string;
      email: string;
      role: Role;
      signupStatus?: SituacaoCadastro;
    },
  ) =>
    ({
      getHandler: () =>
        Object.getOwnPropertyDescriptor(SampleController.prototype, handler)
          ?.value as () => void,
      getClass: () => SampleController,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as never;

  const professor = (signupStatus: SituacaoCadastro) => ({
    userId: '4',
    email: 'docente@cin.ufpe.br',
    role: Role.PROFESSOR,
    signupStatus,
  });

  it.each([
    ['em análise', SituacaoCadastro.EM_ANALISE],
    ['recusado', SituacaoCadastro.RECUSADO],
  ])('barra docente %s nas rotas de docente', (_, signupStatus) => {
    expect(() =>
      guard.canActivate(contextFor('portal', professor(signupStatus))),
    ).toThrow(new ForbiddenException('Seu cadastro ainda não foi validado.'));
  });

  it.each([
    ['em análise', SituacaoCadastro.EM_ANALISE],
    ['recusado', SituacaoCadastro.RECUSADO],
  ])('libera docente %s só nas rotas marcadas', (_, signupStatus) => {
    expect(
      guard.canActivate(contextFor('account', professor(signupStatus))),
    ).toBe(true);
  });

  it('deixa passar docente aprovado', () => {
    expect(
      guard.canActivate(
        contextFor('portal', professor(SituacaoCadastro.APROVADO)),
      ),
    ).toBe(true);
  });

  it('nega papel que a rota não aceita, sem falar de cadastro', () => {
    expect(
      guard.canActivate(
        contextFor('portal', {
          userId: '9',
          email: 'aluno@ufpe.br',
          role: Role.STUDENT,
        }),
      ),
    ).toBe(false);
  });

  it('não confunde docente com organização nas rotas de organização', () => {
    expect(
      guard.canActivate(
        contextFor('orgPortal', professor(SituacaoCadastro.EM_ANALISE)),
      ),
    ).toBe(false);
  });

  it('rota sem @Roles segue livre', () => {
    expect(
      guard.canActivate(
        contextFor('open', professor(SituacaoCadastro.EM_ANALISE)),
      ),
    ).toBe(true);
  });
});
