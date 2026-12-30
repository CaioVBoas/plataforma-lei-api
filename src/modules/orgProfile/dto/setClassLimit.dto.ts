import { IsClassLimit } from '../../../common/validation/classLimit';

export class SetClassLimitDto {
  @IsClassLimit()
  classLimit: number;
}
