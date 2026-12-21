import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CodeSentDto {
  @ApiProperty({ example: 'maria.silva@cin.ufpe.br' })
  sentTo: string;

  @ApiPropertyOptional({
    example: '123456',
    description:
      'Só vem no ambiente local, com EXPOSE_DEMO_CODE=true. Nunca em produção: o código chega só por e-mail.',
  })
  demoCode?: string;

  @ApiProperty({ example: 30 })
  resendIn: number;
}
