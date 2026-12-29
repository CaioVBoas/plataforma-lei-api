import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsString,
  Matches,
} from 'class-validator';

export const MAX_COURSE_KEYS = 40;
const COURSE_KEY_PATTERN = /^[a-z0-9-]+$/;

// O class-validator roda todas as regras mesmo com a lista acima do limite, e a
// de repetição compara item a item. Um a mais basta para a regra do limite.
const dropExcess = (value: unknown): unknown =>
  Array.isArray(value) ? value.slice(0, MAX_COURSE_KEYS + 1) : value;

/** Chaves de cadeiras do catálogo: de 1 a 40, sem repetição. */
export function IsCourseKeys() {
  return applyDecorators(
    Transform(({ value }: { value: unknown }) => dropExcess(value)),
    IsArray({ message: 'Escolha pelo menos uma cadeira.' }),
    ArrayMinSize(1, { message: 'Escolha pelo menos uma cadeira.' }),
    ArrayMaxSize(MAX_COURSE_KEYS, {
      message: `Escolha no máximo ${MAX_COURSE_KEYS} cadeiras.`,
    }),
    ArrayUnique({ message: 'Uma cadeira foi escolhida mais de uma vez.' }),
    IsString({ each: true }),
    Matches(COURSE_KEY_PATTERN, {
      each: true,
      message: 'Uma das cadeiras escolhidas é inválida.',
    }),
  );
}
