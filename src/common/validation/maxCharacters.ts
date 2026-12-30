import { ValidateBy, type ValidationOptions } from 'class-validator';

/**
 * Limite de um texto contado como o `VarChar` do Postgres, por ponto de
 * código. O `MaxLength` ignora o seletor de variação dos emojis.
 */
export function MaxCharacters(
  max: number,
  options?: ValidationOptions,
): PropertyDecorator {
  return ValidateBy(
    {
      name: 'maxCharacters',
      constraints: [max],
      validator: {
        validate: (value) =>
          typeof value === 'string' && [...value].length <= max,
        defaultMessage: () => `O texto passa de ${max} caracteres.`,
      },
    },
    options,
  );
}
