import { z } from 'zod';
import { FakeAiProvider } from './fake.provider';

describe('FakeAiProvider', () => {
  it('responde sempre igual e dentro do schema', async () => {
    const schema = z.object({
      kind: z.literal('demanda'),
      level: z.enum(['A', 'B']),
      hours: z.int().min(5).max(60),
      skills: z.array(z.string().min(30).max(40)).min(2),
      risk: z.string().max(5).nullable(),
      urgent: z.boolean(),
      note: z.string().optional(),
    });
    const request = {
      system: '',
      input: '',
      jsonSchema: z.toJSONSchema(schema),
      maxOutputTokens: 100,
    };
    const provider = new FakeAiProvider();

    const first = await provider.generate(request);
    const second = await provider.generate(request);

    expect(schema.safeParse(JSON.parse(first.text)).error).toBeUndefined();
    expect(second).toEqual(first);
  });
});
