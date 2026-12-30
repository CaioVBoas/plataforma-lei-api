import { ApiProperty } from '@nestjs/swagger';
import { TipoParceiro } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsString } from 'class-validator';
import { trimText } from '../../../common/utils/trimText';
import { IsClassLimit } from '../../../common/validation/classLimit';
import { TermsRegisterDto } from './termsRegister.dto';

export class RegisterPartnerDto extends TermsRegisterDto {
  @ApiProperty({ example: 'ONG Verde Recife' })
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString()
  @IsNotEmpty({ message: 'O nome é obrigatório.' })
  name: string;

  // `type` não é traduzido: o frontend não modela este enum, então ele
  // trafega exatamente como está no banco e fica documentado no Swagger.
  @ApiProperty({
    enum: TipoParceiro,
    enumName: 'TipoParceiro',
    example: TipoParceiro.ORGANIZACAO_SOCIAL_ONG,
  })
  @IsEnum(TipoParceiro, { message: 'Tipo de parceiro inválido.' })
  type: TipoParceiro;

  @ApiProperty({ example: 'Boa Viagem, Recife' })
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString()
  @IsNotEmpty({ message: 'Informe onde a organização fica.' })
  location: string;

  // Quem se cadastra é o ponto focal: o representante da conta e o contato
  // da organização são a mesma pessoa até alguém trocar no perfil.
  @ApiProperty({ example: 'Ana Souza', description: 'Nome do ponto focal' })
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString()
  @IsNotEmpty({ message: 'Informe seu nome.' })
  focalName: string;

  @ApiProperty({ example: 'Coordenadora de projetos', description: 'Cargo' })
  @Transform(({ value }: { value: unknown }) => trimText(value))
  @IsString()
  @IsNotEmpty({ message: 'Informe seu cargo.' })
  focalRole: string;

  @IsClassLimit()
  classLimit: number;
}
