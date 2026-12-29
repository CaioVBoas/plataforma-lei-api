import { applyDecorators } from '@nestjs/common';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsNotEmpty,
  IsString,
} from 'class-validator';

export const MAX_COURSE_KEYS = 40;

/** Chaves de cadeiras do catálogo: de 1 a 40, sem repetição. */
export function IsCourseKeys() {
  return applyDecorators(
    IsArray({ message: 'Escolha pelo menos uma cadeira.' }),
    ArrayMinSize(1, { message: 'Escolha pelo menos uma cadeira.' }),
    ArrayMaxSize(MAX_COURSE_KEYS, {
      message: `Escolha no máximo ${MAX_COURSE_KEYS} cadeiras.`,
    }),
    ArrayUnique({ message: 'Uma cadeira foi escolhida mais de uma vez.' }),
    IsString({ each: true }),
    IsNotEmpty({
      each: true,
      message: 'Uma das cadeiras escolhidas é inválida.',
    }),
  );
}
