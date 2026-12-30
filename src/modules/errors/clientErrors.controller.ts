import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiNoContentResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ClientErrorsService } from './clientErrors.service';
import { ClientErrorDto } from './dto/clientError.dto';

@ApiTags('client-errors')
@Controller('client-errors')
export class ClientErrorsController {
  constructor(private readonly clientErrors: ClientErrorsService) {}

  @Post()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Registra um erro do site (pública)' })
  @ApiNoContentResponse()
  register(@Body() body: ClientErrorDto): void {
    this.clientErrors.register(body);
  }
}
