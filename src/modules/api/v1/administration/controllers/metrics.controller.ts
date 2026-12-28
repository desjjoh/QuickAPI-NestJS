import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ApiPlatformAdmin } from '@/common/decorators/platform-admin.decorator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import {
  PERMISSION_MATRIX,
  PermissionDomain,
} from '@/config/permissions.config';
import { throttlePolicies } from '@/config/throttle-policy.config';
import { AuditAdministrationMetricsDto } from '../models/audit-metrics.model';
import { UserAdministrationMetricsDto } from '../models/user-metrics.model';
import { AdministrationMetricsService } from '../service/metrics.service';

@ApiPlatformAdmin()
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('metrics')
@Throttle({ default: throttlePolicies.administrationRead })
export class AdministrationMetricsController {
  public constructor(private readonly metrics: AdministrationMetricsService) {}

  @Get('users')
  @ApiOperation({
    summary: 'Read Account management metrics',
    description:
      'Returns the account total, monthly account population, and MFA counts.',
  })
  @ApiOkResponse({ type: UserAdministrationMetricsDto })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION].READ_USERS,
  )
  public getUserMetrics(): Promise<UserAdministrationMetricsDto> {
    return this.metrics.readUsers();
  }

  @Get('audits')
  @ApiOperation({
    summary: 'Read Audit log metrics',
    description:
      'Returns calendar counts in the administrator’s profile time zone and rolling totals from the start of each cutoff’s 15-minute interval through the live interval.',
  })
  @ApiOkResponse({ type: AuditAdministrationMetricsDto })
  @Permissions(PERMISSION_MATRIX[PermissionDomain.AUDIT].SEARCH_AUDIT)
  public getAuditMetrics(
    @CurrentUser() user: UserEntity,
  ): Promise<AuditAdministrationMetricsDto> {
    return this.metrics.readAudits(user.profile.region.timezone.key);
  }
}
