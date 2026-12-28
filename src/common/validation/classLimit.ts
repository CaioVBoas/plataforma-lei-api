import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { isInt, max, min, ValidateBy } from 'class-validator';

const MIN_CLASS_LIMIT = 1;
const MAX_CLASS_LIMIT = 50;

const CLASS_LIMIT_MESSAGE =
  'Informe com quantas turmas a organização quer trabalhar ao mesmo tempo.';

/**
 * Uma regra só, para o campo ausente ou inválido responder com uma única
 * mensagem em vez de uma por restrição.
 */
export function IsClassLimit(): PropertyDecorator {
  return applyDecorators(
    ApiProperty({
      type: 'integer',
      minimum: MIN_CLASS_LIMIT,
      maximum: MAX_CLASS_LIMIT,
      example: 3,
      description: 'Turmas com que a organização quer trabalhar ao mesmo tempo',
    }),
    ValidateBy({
      name: 'isClassLimit',
      validator: {
        validate: (value) =>
          isInt(value) &&
          min(value, MIN_CLASS_LIMIT) &&
          max(value, MAX_CLASS_LIMIT),
        defaultMessage: () => CLASS_LIMIT_MESSAGE,
      },
    }),
  );
}
