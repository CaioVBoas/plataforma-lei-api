import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  catalogIdsOf,
  programsOf,
  toCatalogOption,
} from './courseCatalog.options';

describe('courseCatalog.options', () => {
  describe('programsOf', () => {
    it('lista cada curso uma vez, na ordem CC, EC, SI, IA', () => {
      const programs = [
        { program: 'SI' },
        { program: 'CC' },
        { program: 'SI' },
      ] as Parameters<typeof programsOf>[0];

      expect(programsOf(programs)).toEqual(['CC', 'SI']);
    });
  });

  describe('toCatalogOption', () => {
    it('devolve só chave, código, nome e cursos, sem ementa nem conteúdo', () => {
      const row = {
        key: 'banco-de-dados',
        code: 'IF682',
        name: 'Banco de Dados',
        programs: [{ program: 'IA' }],
        syllabus: 'ementa completa',
        content: 'conteúdo programático',
      };
      const option = toCatalogOption(row);

      expect(option).toEqual({
        key: 'banco-de-dados',
        code: 'IF682',
        name: 'Banco de Dados',
        programs: ['IA'],
      });
    });
  });

  describe('catalogIdsOf', () => {
    const dbWith = (rows: { id: number }[]) =>
      ({
        catalogCourse: { findMany: jest.fn().mockResolvedValue(rows) },
      }) as unknown as Prisma.TransactionClient;

    it('devolve os ids das chaves escolhidas', async () => {
      await expect(
        catalogIdsOf(dbWith([{ id: 3 }, { id: 4 }]), ['a', 'b']),
      ).resolves.toEqual([3, 4]);
    });

    it('recusa quando uma chave não existe no catálogo', async () => {
      await expect(
        catalogIdsOf(dbWith([{ id: 3 }]), ['a', 'sumiu']),
      ).rejects.toThrow(
        new BadRequestException(
          'Uma das cadeiras escolhidas não está mais no catálogo. Escolha de novo.',
        ),
      );
    });
  });
});
