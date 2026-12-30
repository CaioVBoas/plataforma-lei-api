import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ClientErrorsController } from './clientErrors.controller';
import { ClientErrorsService } from './clientErrors.service';
import { ErrorAlertService } from './errorAlert.service';
import { ErrorsFilter } from './errors.filter';

@Module({
  controllers: [ClientErrorsController],
  providers: [
    ErrorAlertService,
    ClientErrorsService,
    // No módulo, e não no main.ts, para os testes e2e passarem por ele.
    { provide: APP_FILTER, useClass: ErrorsFilter },
  ],
})
export class ErrorsModule {}
