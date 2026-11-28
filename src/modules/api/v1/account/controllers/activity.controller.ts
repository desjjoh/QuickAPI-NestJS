import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { EntityIdParam } from '@/common/decorators/id-param.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { CsrfGuard } from '@/common/guards/csrf.guard';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import { NanoIdParamPipe } from '@/common/pipes/nanoid.pipe';
import {
  PERMISSION_MATRIX,
  PermissionDomain,
} from '@/config/permissions.config';
import { throttlePolicies } from '@/config/throttle-policy.config';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { ActivityApiService } from '../services/activity.service';
import { AccountActivitySearchQueryDto } from '@/common/models/audit.model';
import { AccountActivitySummaryPageDto } from '@/common/models/audit-summary.model';
import { AccountActivityDetailDto } from '../models/activity-detail.model';

@ApiTags('Account Activity')
@ApiBearerAuth('access-token')
@Controller('activity')
@UseGuards(CsrfGuard, JwtAuthGuard, PermissionsGuard)
@Throttle({ default: throttlePolicies.sessionRead })
export class ActivityApiController {
  public constructor(private readonly service: ActivityApiService) {}

  @Get()
  @ApiOperation({
    summary: 'List my account activity',
    description:
      'Returns summaries of actions initiated by the authenticated user across all domains. Use the activity ID to read the Profile activity detail.',
  })
  @ApiOkResponse({ type: AccountActivitySummaryPageDto })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.ACCOUNT_MANAGEMENT]
      .READ_CURRENT_USER_ACTIVITY,
  )
  public findAll(
    @CurrentUser() user: UserEntity,
    @Query() query: AccountActivitySearchQueryDto,
  ): Promise<AccountActivitySummaryPageDto> {
    return this.service.findForUser(user, query);
  }

  @Get(':id')
  @EntityIdParam
  @ApiOperation({
    summary: 'Read my account activity record',
    description:
      'Returns the event, timestamp, IP location, and parsed client details for an action initiated by the authenticated user.',
  })
  @ApiOkResponse({ type: AccountActivityDetailDto })
  @ApiNotFoundResponse({ description: 'Activity record not found.' })
  @ApiUnprocessableEntityResponse({
    description: 'The activity ID must be a 16-character base62 NanoID.',
  })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.ACCOUNT_MANAGEMENT]
      .READ_CURRENT_USER_ACTIVITY,
  )
  public detail(
    @CurrentUser() user: UserEntity,
    @Param('id', NanoIdParamPipe) id: string,
  ): Promise<AccountActivityDetailDto> {
    return this.service.detail(user, id);
  }
}
