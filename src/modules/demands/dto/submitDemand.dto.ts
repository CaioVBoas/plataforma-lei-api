import { ApiProperty } from '@nestjs/swagger';
import { Equals } from 'class-validator';
import { CONSENT_REQUIRED } from '../consent';
import { SaveDraftDto } from './saveDraft.dto';

export class SubmitDemandDto extends SaveDraftDto {
  @ApiProperty({ example: true, enum: [true] })
  @Equals(true, { message: CONSENT_REQUIRED })
  consent: boolean;
}
