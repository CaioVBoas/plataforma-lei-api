import { ConfigService } from '@nestjs/config';
import { ForcaMatch } from '@prisma/client';
import { InvitationThreshold } from './invitationThreshold';

describe('InvitationThreshold', () => {
  function strengths(value: string | undefined) {
    const config = new ConfigService();
    jest.spyOn(config, 'get').mockReturnValue(value);
    return new InvitationThreshold(config).strengths;
  }

  it.each([undefined, '', '  ', 'strong', ' STRONG '])(
    'só aceita match forte com %j',
    (value) => {
      expect(strengths(value)).toEqual([ForcaMatch.FORTE]);
    },
  );

  it('com good aceita forte e bom, nesta ordem', () => {
    expect(strengths('good')).toEqual([ForcaMatch.FORTE, ForcaMatch.BOA]);
  });

  it.each(['weak', 'forte', 'boa', 'strong,good'])(
    'não sobe com %j',
    (value) => {
      expect(() => strengths(value)).toThrow(
        `AUTOMATIC_INVITATION_MIN_STRENGTH inválido: "${value}". Use strong ou good.`,
      );
    },
  );
});
