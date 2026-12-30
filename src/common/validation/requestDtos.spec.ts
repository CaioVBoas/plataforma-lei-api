import { TipoParceiro } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateAccountDto } from '../../modules/account/dto/updateAccount.dto';
import { ConfirmDeliveryDto } from '../../modules/org-portal/dto/confirmDelivery.dto';
import { CreatePanelRequestDto } from '../../modules/panel/dto/createPanelRequest.dto';
import { UpdatePanelDto } from '../../modules/panel/dto/updatePanel.dto';
import { CompleteMilestoneDto } from '../../modules/projects/dto/completeMilestone.dto';
import { CreateProposalDto } from '../../modules/projects/dto/createProposal.dto';
import { EndReasonDto } from '../../modules/projects/dto/endReason.dto';
import { RegisterPartnerDto } from '../../modules/auth/dto/registerPartner.dto';
import { RegisterProfessorDto } from '../../modules/auth/dto/registerProfessor.dto';
import { SetClassLimitDto } from '../../modules/orgProfile/dto/setClassLimit.dto';
import { UpdateOrgAccountDto } from '../../modules/orgProfile/dto/updateOrgAccount.dto';
import { UpdateOrgImagesDto } from '../../modules/orgProfile/dto/updateOrgImages.dto';
import { UpdateOrgProfileDto } from '../../modules/orgProfile/dto/updateOrgProfile.dto';

/** Mesma configuração do ValidationPipe global em `main.ts`. */
async function errorsOf<T extends object>(
  cls: new () => T,
  body: Record<string, unknown>,
): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, body), {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  const flatten = (list: typeof errors): string[] =>
    list.flatMap((error) => [
      ...Object.values(error.constraints ?? {}),
      ...flatten(error.children ?? []),
    ]);

  return flatten(errors);
}

describe('validação dos corpos de requisição', () => {
  describe('RegisterProfessorDto', () => {
    const valid = {
      email: 'maria.silva@cin.ufpe.br',
      password: 'senhaSegura123',
      name: 'Maria Silva',
      department: 'Centro de Informática',
      courseKeys: ['banco-de-dados'],
    };

    it.each(['maria@ufpe.br', 'maria@cin.ufpe.br', 'Maria@CIN.UFPE.BR'])(
      'aceita e-mail institucional %s',
      async (email) => {
        await expect(
          errorsOf(RegisterProfessorDto, { ...valid, email }),
        ).resolves.toEqual([]);
      },
    );

    it.each(['maria@gmail.com', 'maria@ufpe.br.com', 'maria@outraufpe.br.org'])(
      'recusa e-mail fora da UFPE (%s)',
      async (email) => {
        await expect(
          errorsOf(RegisterProfessorDto, { ...valid, email }),
        ).resolves.toContain('Use seu e-mail @ufpe.br ou @cin.ufpe.br.');
      },
    );

    it('exige e-mail', async () => {
      await expect(
        errorsOf(RegisterProfessorDto, { ...valid, email: undefined }),
      ).resolves.toContain('O e-mail é obrigatório.');
    });

    it('exige departamento', async () => {
      await expect(
        errorsOf(RegisterProfessorDto, { ...valid, department: '' }),
      ).resolves.toContain('Informe o departamento.');
    });

    it.each([
      ['ausente', undefined],
      ['vazia', []],
    ])('exige pelo menos uma cadeira (%s)', async (_, courseKeys) => {
      await expect(
        errorsOf(RegisterProfessorDto, { ...valid, courseKeys }),
      ).resolves.toContain('Escolha pelo menos uma cadeira.');
    });

    it('recusa a mesma cadeira duas vezes', async () => {
      await expect(
        errorsOf(RegisterProfessorDto, {
          ...valid,
          courseKeys: ['banco-de-dados', 'banco-de-dados'],
        }),
      ).resolves.toContain('Uma cadeira foi escolhida mais de uma vez.');
    });

    it('recusa mais de 40 cadeiras', async () => {
      const courseKeys = Array.from({ length: 41 }, (_, i) => `cadeira-${i}`);

      await expect(
        errorsOf(RegisterProfessorDto, { ...valid, courseKeys }),
      ).resolves.toContain('Escolha no máximo 40 cadeiras.');
    });

    it('corta a lista enorme antes de comparar as cadeiras', () => {
      const courseKeys = Array.from({ length: 5000 }, (_, i) => `cadeira-${i}`);

      const dto = plainToInstance(RegisterProfessorDto, {
        ...valid,
        courseKeys,
      });

      expect(dto.courseKeys).toHaveLength(41);
    });

    it.each(['banco\u0000', 'Banco de Dados', ''])(
      'recusa chave fora do formato do catálogo (%j)',
      async (key) => {
        await expect(
          errorsOf(RegisterProfessorDto, { ...valid, courseKeys: [key] }),
        ).resolves.toContain('Uma das cadeiras escolhidas é inválida.');
      },
    );

    it('aceita até 40 cadeiras', async () => {
      const courseKeys = Array.from({ length: 40 }, (_, i) => `cadeira-${i}`);

      await expect(
        errorsOf(RegisterProfessorDto, { ...valid, courseKeys }),
      ).resolves.toEqual([]);
    });
  });

  describe('RegisterPartnerDto', () => {
    const valid = {
      email: 'contato@ongverde.org',
      password: 'senhaSegura123',
      name: 'ONG Verde Recife',
      type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      location: 'Boa Viagem, Recife',
      focalName: 'Ana Souza',
      focalRole: 'Coordenadora',
      classLimit: 3,
    };

    it('aceita o cadastro completo, com e-mail de qualquer domínio', async () => {
      await expect(errorsOf(RegisterPartnerDto, valid)).resolves.toEqual([]);
    });

    it.each([
      ['location', 'Informe onde a organização fica.'],
      ['focalName', 'Informe seu nome.'],
      ['focalRole', 'Informe seu cargo.'],
    ])('exige %s', async (field, message) => {
      await expect(
        errorsOf(RegisterPartnerDto, { ...valid, [field]: '' }),
      ).resolves.toContain(message);
    });
  });

  describe('textos obrigatórios em RegisterPartnerDto', () => {
    const valid = {
      email: 'contato@ongverde.org',
      password: 'senhaSegura123',
      name: 'ONG Verde Recife',
      type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
      location: 'Boa Viagem, Recife',
      focalName: 'Ana Souza',
      focalRole: 'Coordenadora',
      classLimit: 3,
    };
    const messages = [
      ['name', 'O nome é obrigatório.'],
      ['location', 'Informe onde a organização fica.'],
      ['focalName', 'Informe seu nome.'],
      ['focalRole', 'Informe seu cargo.'],
    ];

    it.each(messages)('recusa %s só com espaços', async (field, message) => {
      await expect(
        errorsOf(RegisterPartnerDto, { ...valid, [field]: ' \t\n ' }),
      ).resolves.toEqual([message]);
    });

    it('apara as pontas', () => {
      expect(
        plainToInstance(RegisterPartnerDto, {
          ...valid,
          location: '  Recife ',
        }).location,
      ).toBe('Recife');
    });
  });

  describe.each([
    ['RegisterPartnerDto', RegisterPartnerDto],
    ['SetClassLimitDto', SetClassLimitDto],
  ])('limite de turmas em %s', (_, dto) => {
    const limitErrors = async (classLimit: unknown) => {
      const body =
        dto === SetClassLimitDto
          ? { classLimit }
          : {
              email: 'contato@ongverde.org',
              password: 'senhaSegura123',
              name: 'ONG Verde Recife',
              type: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
              location: 'Boa Viagem, Recife',
              focalName: 'Ana Souza',
              focalRole: 'Coordenadora',
              classLimit,
            };
      return errorsOf<object>(dto, body);
    };

    it.each([1, 50])('aceita %i', async (value) => {
      await expect(limitErrors(value)).resolves.toEqual([]);
    });

    it.each([
      ['ausente', undefined],
      ['nulo', null],
      ['zero', 0],
      ['negativo', -1],
      ['decimal', 2.5],
      ['acima de 50', 51],
      ['em texto', '3'],
    ])('recusa valor %s com uma mensagem só', async (_, value) => {
      await expect(limitErrors(value)).resolves.toEqual([
        'Informe com quantas turmas a organização quer trabalhar ao mesmo tempo.',
      ]);
    });
  });

  describe.each([
    ['UpdateOrgAccountDto', UpdateOrgAccountDto],
    ['UpdateOrgProfileDto', UpdateOrgProfileDto],
  ])('%s', (_, dto) => {
    it('não aceita o limite de turmas', async () => {
      await expect(errorsOf<object>(dto, { classLimit: 3 })).resolves.toEqual([
        'property classLimit should not exist',
      ]);
    });
  });

  describe('UpdateAccountDto', () => {
    it.each([{ photo: '' }, { photo: 'data:image/jpeg;base64,/9j/4AAQ' }])(
      'aceita foto vazia ou em data URL (%o)',
      async (body) => {
        await expect(errorsOf(UpdateAccountDto, body)).resolves.toEqual([]);
      },
    );

    it.each([
      'https://exemplo.org/foto.jpg',
      'data:text/html;base64,PGh0bWw+',
      'data:image/svg+xml;base64,PHN2Zz4=',
    ])('recusa foto que não é imagem em data URL (%s)', async (photo) => {
      await expect(errorsOf(UpdateAccountDto, { photo })).resolves.toContain(
        'A foto precisa ser uma imagem.',
      );
    });

    it('recusa troca de e-mail', async () => {
      await expect(
        errorsOf(UpdateAccountDto, { email: 'outro@ufpe.br' }),
      ).resolves.toContain('property email should not exist');
    });

    it('recusa nome em branco', async () => {
      await expect(errorsOf(UpdateAccountDto, { name: '' })).resolves.toContain(
        'Informe seu nome.',
      );
    });
  });

  describe('UpdateOrgProfileDto', () => {
    it('valida o contato aninhado', async () => {
      const errors = await errorsOf(UpdateOrgProfileDto, {
        contact: { focalName: '', email: 'sem-arroba' },
      });

      expect(errors).toEqual(
        expect.arrayContaining([
          'Informe quem é o ponto focal.',
          'Informe um e-mail válido para o ponto focal.',
        ]),
      );
    });

    it('recusa troca do nome da organização', async () => {
      await expect(
        errorsOf(UpdateOrgProfileDto, { name: 'Outro nome' }),
      ).resolves.toContain('property name should not exist');
    });

    it('recusa tipo fora do enum', async () => {
      await expect(
        errorsOf(UpdateOrgProfileDto, { type: 'Órgão público' }),
      ).resolves.toContain('Tipo de parceiro inválido.');
    });
  });

  it('recusa nome do ponto focal só com espaços ao editar', async () => {
    const [account] = await errorsOf(UpdateOrgAccountDto, { name: '   ' });
    expect(account).toContain('Informe seu nome.');
    const contact = { focalName: ' \t ', email: 'renata@exemplo.org.br' };
    await expect(
      errorsOf(UpdateOrgProfileDto, { contact }),
    ).resolves.not.toHaveLength(0);
    await expect(
      errorsOf(UpdateOrgProfileDto, {
        contact: { ...contact, focalName: 'Renata' },
      }),
    ).resolves.toHaveLength(0);
  });

  describe('UpdateOrgImagesDto', () => {
    it('aceita remover o logo e trocar a capa', async () => {
      await expect(
        errorsOf(UpdateOrgImagesDto, {
          logo: '',
          cover: 'data:image/jpeg;base64,/9j/4AAQ',
        }),
      ).resolves.toEqual([]);
    });

    it('recusa logo que não é imagem', async () => {
      await expect(
        errorsOf(UpdateOrgImagesDto, { logo: 'logo.png' }),
      ).resolves.toContain('Envie uma imagem.');
    });
  });

  describe('CompleteMilestoneDto', () => {
    it.each([[[]], ['resumo'], [1]])(
      'recusa resultado que não é um objeto (%j)',
      async (outcome) => {
        await expect(
          errorsOf(CompleteMilestoneDto, { outcome }),
        ).resolves.not.toEqual([]);
      },
    );

    it('aceita o resultado completo', async () => {
      await expect(
        errorsOf(CompleteMilestoneDto, {
          outcome: { summary: 'Entregue.', adoption: 'in_use' },
        }),
      ).resolves.toEqual([]);
    });
  });

  // O banco conta o seletor de variação do emoji, então a validação também.
  describe('limite de texto contado como no banco', () => {
    const emoji = '\u2764\uFE0F';
    const cases = [
      ['scope', 2000, UpdatePanelDto, { version: 1 }],
      ['deliverables', 2000, UpdatePanelDto, { version: 1 }],
      ['text', 1000, CreatePanelRequestDto, {}],
      ['comment', 1000, ConfirmDeliveryDto, {}],
    ] as const;

    it.each(cases)(
      '%s aceita até %i caracteres',
      async (field, limit, dto, rest) => {
        await expect(
          errorsOf(dto as new () => object, {
            ...rest,
            [field]: emoji.repeat(limit / 2),
          }),
        ).resolves.toEqual([]);
      },
    );

    it.each(cases)(
      '%s recusa o que passa de %i caracteres',
      async (field, limit, dto, rest) => {
        await expect(
          errorsOf(dto as new () => object, {
            ...rest,
            [field]: `${emoji.repeat(limit / 2)}a`,
          }),
        ).resolves.toHaveLength(1);
      },
    );
  });

  describe('textos da proposta', () => {
    // Cada coração são dois caracteres para o banco
    const heart = '\u2764\ufe0f';

    it('conta o recado da proposta como o banco', async () => {
      const proposal = { demandId: 1, courseId: 1 };
      await expect(
        errorsOf(CreateProposalDto, {
          ...proposal,
          message: heart.repeat(300),
        }),
      ).resolves.toEqual([]);
      await expect(
        errorsOf(CreateProposalDto, {
          ...proposal,
          message: heart.repeat(301),
        }),
      ).resolves.toEqual(['O recado passa de 600 caracteres.']);
    });

    it('conta o motivo do encerramento como o banco', async () => {
      await expect(
        errorsOf(EndReasonDto, { reason: heart.repeat(250) }),
      ).resolves.toEqual([]);
      await expect(
        errorsOf(EndReasonDto, { reason: heart.repeat(251) }),
      ).resolves.toEqual(['O motivo passa de 500 caracteres.']);
    });
  });
});
