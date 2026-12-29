import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../../common/enums/role.enum';
import { RolesGuard } from '../auth/guards/roles.guard';
import { OrgProfileController } from './orgProfile.controller';

describe('POST /org-portal/account/class-limit', () => {
  const guard = new RolesGuard(new Reflector());

  const callAs = (role: Role) =>
    guard.canActivate({
      // eslint-disable-next-line @typescript-eslint/unbound-method
      getHandler: () => OrgProfileController.prototype.setClassLimit,
      getClass: () => OrgProfileController,
      switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
    } as unknown as ExecutionContext);

  it('barra o docente', () => {
    expect(callAs(Role.PROFESSOR)).toBe(false);
  });

  it('libera a organização', () => {
    expect(callAs(Role.ORGANIZATION)).toBe(true);
  });
});
