import { type ClassConstructor, plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CONSENT_REQUIRED } from '../consent';
import { SubmitDemandDto } from './submitDemand.dto';
import { TriageAnswerDto } from './triageAnswer.dto';

const messages = async (dto: ClassConstructor<object>, body: object) =>
  (await validate(plainToInstance(dto, body))).flatMap((error) =>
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

  it('mede a resposta sem os espaços das pontas', async () => {
    const answer = ` ${'a'.repeat(1000)} `;

    await expect(
      messages(TriageAnswerDto, { answer, consent: true }),
    ).resolves.toEqual([]);
    await expect(
      messages(TriageAnswerDto, { answer: `a${answer}`, consent: true }),
    ).resolves.toEqual([
      'A resposta passa de 1000 caracteres. Encurte e tente de novo.',
    ]);
  });

  it('aceita o pedido completo', async () => {
    await expect(
      messages(SubmitDemandDto, { draft: {}, consent: true }),
    ).resolves.toEqual([]);
    await expect(
      messages(TriageAnswerDto, { answer: 'Sim', consent: true }),
    ).resolves.toEqual([]);
  });
});
