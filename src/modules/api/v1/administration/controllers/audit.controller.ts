import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { throttlePolicies } from '@/config/throttle-policy.config';
import { EntityIdParam } from '@/common/decorators/id-param.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import { NanoIdParamPipe } from '@/common/pipes/nanoid.pipe';
import {
  PERMISSION_MATRIX,
  PermissionDomain,
} from '@/config/permissions.config';
import { AuditAdministrationService } from '../service/audit.service';
import {
  AuditEventDto,
  AuditSearchQueryDto,
} from '@/common/models/audit.model';
import { AuditSummaryPageDto } from '@/common/models/audit-summary.model';

@ApiTags('Audit Administration')
@ApiBearerAuth('access-token')
@Controller('audits')
@Throttle({ default: throttlePolicies.administrationRead })
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AuditAdministrationController {
  public constructor(private readonly service: AuditAdministrationService) {}

  @Get()
  @ApiOperation({
    summary: 'Search audit records',
    description:
      'Returns audit event summaries with location and the current initiating user name when available. Use the audit ID to read the full record.',
  })
  @ApiOkResponse({ type: AuditSummaryPageDto })
  @Permissions(PERMISSION_MATRIX[PermissionDomain.AUDIT].SEARCH_AUDIT)
  public search(
    @Query() query: AuditSearchQueryDto,
  ): Promise<AuditSummaryPageDto> {
    return this.service.search(query);
  }

  @Get(':id')
  @EntityIdParam
  @ApiOperation({
    summary: 'Read approved audit record detail',
    description:
      'Returns the complete redacted audit event with IP geolocation, a validated administration reason code, and the display-only initiating user when resolvable. Actor display information is current, not an event-time identity snapshot.',
  })
  @ApiOkResponse({ type: AuditEventDto })
  @Permissions(PERMISSION_MATRIX[PermissionDomain.AUDIT].READ_AUDIT_DETAIL)
  public detail(
    @Param('id', NanoIdParamPipe) id: string,
  ): Promise<AuditEventDto> {
    return this.service.detail(id);
  }
}
