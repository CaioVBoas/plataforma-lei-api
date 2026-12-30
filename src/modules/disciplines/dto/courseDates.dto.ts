import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { IsISO8601, Matches } from 'class-validator';

function IsDay(example: string, name: string) {
  const message = `Informe ${name} como AAAA-MM-DD.`;
  return applyDecorators(
    ApiProperty({ example }),
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message }),
    IsISO8601({ strict: true }, { message }),
  );
}

export class CourseDatesDto {
  @IsDay('2027-04-09', 'o prazo do SIGAA')
  linkDeadline: string;

  @IsDay('2027-05-07', 'a entrega parcial')
  midtermAt: string;

  @IsDay('2027-06-25', 'a entrega final')
  finalAt: string;

  @IsDay('2027-07-02', 'o fim do semestre')
  endsAt: string;
}
