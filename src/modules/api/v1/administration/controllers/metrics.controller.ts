import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiPlatformAdmin } from '@/common/decorators/platform-admin.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import {
  PERMISSION_MATRIX,
  PermissionDomain,
} from '@/config/permissions.config';
import { throttlePolicies } from '@/config/throttle-policy.config';
import { UserAdministrationMetricsDto } from '../models/user-metrics.model';
import { UserAdministrationMetricsService } from '../service/user-metrics.service';

@ApiPlatformAdmin()
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('metrics')
@Throttle({ default: throttlePolicies.administrationRead })
export class AdministrationMetricsController {
  public constructor(
    private readonly userMetrics: UserAdministrationMetricsService,
  ) {}

  @Get('users')
  @ApiOperation({
    summary: 'Read User Management metrics',
    description:
      'Returns grouped user, active session, account activity, and MFA counts.',
  })
  @ApiOkResponse({ type: UserAdministrationMetricsDto })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION].READ_USERS,
  )
  public getUserMetrics(): Promise<UserAdministrationMetricsDto> {
    return this.userMetrics.read();
  }
}
