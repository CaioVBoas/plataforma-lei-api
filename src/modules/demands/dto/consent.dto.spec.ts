import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CONSENT_REQUIRED } from '../consent';
import { SubmitDemandDto } from './submitDemand.dto';
import { TriageAnswerDto } from './triageAnswer.dto';

const messages = async (
  dto: typeof SubmitDemandDto | typeof TriageAnswerDto,
  body: object,
) =>
  (await validate(plainToInstance(dto, body) as object)).flatMap((error) =>
    Object.values(error.constraints ?? {}),
  );

describe('consentimento no corpo do pedido', () => {
  it.each([undefined, false, 'true'])(
    'é exigido como verdadeiro (veio %p)',
    async (consent) => {
      await expect(
        messages(SubmitDemandDto, { draft: {}, consent }),
      ).resolves.toEqual([CONSENT_REQUIRED]);
      await expect(
        messages(TriageAnswerDto, { answer: 'Sim', consent }),
      ).resolves.toEqual([CONSENT_REQUIRED]);
    },
  );

  it('aceita o pedido completo', async () => {
    await expect(
      messages(SubmitDemandDto, { draft: {}, consent: true }),
    ).resolves.toEqual([]);
    await expect(
      messages(TriageAnswerDto, { answer: 'Sim', consent: true }),
    ).resolves.toEqual([]);
  });
});
