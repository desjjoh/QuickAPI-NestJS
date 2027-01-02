import { Controller, Get, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';

import { Throttle } from '@nestjs/throttler';
import { SecurityApiService } from '../services/security.service';
import { CsrfDto } from '../models/csrf.model';
import { throttlePolicies } from '@/config/throttle-policy.config';

@ApiTags('Request Security')
@Controller()
export class SecurityApiController {
  constructor(private readonly svc: SecurityApiService) {}

  // GET /csrf
  @Get('/csrf')
  @Throttle({ default: throttlePolicies.csrf })
  @ApiOperation({
    summary: 'Issue CSRF token',
    description:
      'Sets a random secret in an HttpOnly cookie and returns the derived token for the X-CSRF-Token request header.',
  })
  @ApiOkResponse({
    description: 'CSRF token generated successfully.',
    type: CsrfDto,
  })
  public async getCsrf(
    @Res({ passthrough: true }) res: Response,
  ): Promise<CsrfDto> {
    return this.svc.issueCsrf(res);
  }
}
