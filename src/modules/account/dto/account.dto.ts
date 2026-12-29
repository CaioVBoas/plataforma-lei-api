import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { SignupStatus } from '../../../common/mappers/signupStatus.mapper';
import { CatalogOptionDto } from '../../courseCatalog/dto/catalogOption.dto';

export class AccountCourseDto extends CatalogOptionDto {
  @ApiProperty({
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
    example: 'PENDING',
  })
  status: SignupStatus;
}

export class AccountDto {
  @ApiProperty({ example: 'Paola Accioly' })
  name: string;

  @ApiProperty({ example: 'paola.accioly@ufpe.br' })
  email: string;

  @ApiProperty({ example: 'Centro de Informática' })
  department: string;

  @ApiProperty({
    example: '(81) 99876-1234',
    description: 'Vazio quando não informado',
  })
  phone: string;

  @ApiPropertyOptional({
    example: 'data:image/jpeg;base64,/9j/4AAQ...',
    description: 'Ausente quando o docente não tem foto',
  })
  photo?: string;

  @ApiProperty({ example: false })
  tutorialSeen: boolean;

  @ApiProperty({
    enum: ['PENDING', 'APPROVED', 'REJECTED'],
    example: 'PENDING',
  })
  signupStatus: SignupStatus;

  @ApiProperty({ type: [AccountCourseDto] })
  courses: AccountCourseDto[];
}
