import { ApiProperty } from '@nestjs/swagger';
import {
  IsCourseKeys,
  MAX_COURSE_KEYS,
} from '../../courseCatalog/dto/courseKeys.decorator';

export class UpdateCoursesDto {
  @ApiProperty({
    example: ['banco-de-dados', 'engenharia-de-software'],
    description:
      'Escolha completa de cadeiras. Cadeira aprovada não sai por causa da lista.',
    type: [String],
    minItems: 1,
    maxItems: MAX_COURSE_KEYS,
  })
  @IsCourseKeys()
  courseKeys: string[];
}
