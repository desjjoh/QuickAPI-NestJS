import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { ApiPlatformAdmin } from '@/common/decorators/platform-admin.decorator';
import { JwtAuthGuard } from '@/common/guards/jwt.guard';
import { PermissionsGuard } from '@/common/guards/permission.guard';
import {
  PERMISSION_MATRIX,
  PermissionDomain,
} from '@/config/permissions.config';
import { UserPaginationOptions } from '@/modules/domain/identity/models/user.model';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiOkResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiNoContentResponse,
  ApiForbiddenResponse,
  ApiConflictResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { EntityIdParam } from '@/common/decorators/id-param.decorator';
import { Idempotent } from '@/common/decorators/idempotent.decorator';
import { NanoIdParamPipe } from '@/common/pipes/nanoid.pipe';
import { UserAdminService } from '../service/users.service';
import { throttlePolicies } from '@/config/throttle-policy.config';
import { Throttle } from '@nestjs/throttler';
import { UserAdministrationActionDto } from '../models/user-action.model';
import { UserAdministrationSummaryPageDto } from '../models/user-summary.model';
import { UserAdministrationDto } from '@/modules/domain/identity/models/user-administration.model';
import { UserActivityAdminService } from '../service/user-activity.service';

import {
  AuditEventPageDto,
  UserActivitySearchQueryDto,
} from '@/common/models/audit.model';

@ApiPlatformAdmin()
@ApiBearerAuth('access-token')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('users')
@Throttle({ default: throttlePolicies.administrationRead })
export class UserAdministrationController {
  public constructor(
    private readonly svc: UserAdminService,
    private readonly activity: UserActivityAdminService,
  ) {}

  // GET /
  @Get('')
  @ApiOperation({
    summary: 'List paginated users',
    description:
      'Returns paginated user summaries with email, name, avatar URL, roles, status, and the administration version required for deletion. Combine search with status, role, MFA, registration and last sign-in filters. Repeat status or role to match any key in that group.',
  })
  @ApiOkResponse({
    description: 'Paginated user records returned successfully.',
    type: UserAdministrationSummaryPageDto,
  })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION].READ_USERS,
  )
  public async getPaginatedUsers(
    @CurrentUser() actor: UserEntity,
    @Query() pageOptions: UserPaginationOptions,
  ): Promise<UserAdministrationSummaryPageDto> {
    return this.svc.paginateUsers(actor, pageOptions);
  }

  // GET /:id
  @Get(':id')
  @ApiOperation({
    summary: 'Get user by ID',
    description:
      'Returns a user administration record with identity, profile, roles, permission data and version. Send version as expected_version for deletion.',
  })
  @ApiOkResponse({
    description: 'User record returned successfully.',
    type: UserAdministrationDto,
  })
  @ApiNotFoundResponse({
    description: 'No user was found for the provided ID.',
  })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION].READ_USERS,
  )
  @EntityIdParam
  public async getUserById(
    @Param('id', NanoIdParamPipe) id: string,
  ): Promise<UserAdministrationDto> {
    return this.svc.findUser(id);
  }

  // GET /:id/activity
  @Get(':id/activity')
  @ApiOperation({
    summary: 'List retained activity for a user',
    description:
      'Returns a paginated audit history whose subject is the selected user, including display-only initiators with current status. This works for tombstoned users; initiating users are distinct from the selected subject.',
  })
  @ApiOkResponse({ type: AuditEventPageDto })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION]
      .READ_ADMINISTRATION_USER_ACTIVITY,
  )
  @EntityIdParam
  public getUserActivity(
    @Param('id', NanoIdParamPipe) id: string,
    @Query() query: UserActivitySearchQueryDto,
  ): Promise<AuditEventPageDto> {
    return this.activity.findForUser(id, query);
  }

  // POST /:id/revoke-sessions
  @Post(':id/revoke-sessions')
  @Idempotent('identity.administration.user.revoke_sessions')
  @Throttle({ default: throttlePolicies.administrationMutation })
  @ApiOperation({
    summary: 'Revoke all sessions for a user',
    description:
      'Revokes the target account’s active sessions and records the administrative action. The account status and administration version remain unchanged. The action succeeds even if there are no active sessions.',
  })
  @ApiForbiddenResponse({
    description:
      'The actor lacks session revocation permission or cannot manage this account.',
  })
  @ApiConflictResponse({
    description:
      'Stale expected_version, changed keyed payload, or overlapping keyed request.',
  })
  @ApiUnprocessableEntityResponse({
    description: 'A valid expected_version and reason_code are required.',
  })
  @EntityIdParam
  @ApiNoContentResponse({
    description: 'All user sessions revoked successfully.',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNotFoundResponse({
    description: 'No user account was found for the provided ID.',
  })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION]
      .REVOKE_USER_SESSIONS,
  )
  public async revokeUserSessions(
    @CurrentUser() actor: UserEntity,
    @Param('id', NanoIdParamPipe) id: string,
    @Body() dto: UserAdministrationActionDto,
  ): Promise<void> {
    return this.svc.revokeUserSessions(actor, id, dto);
  }

  // POST /:id/delete
  @Post(':id/delete')
  @Idempotent('identity.administration.user.delete')
  @Throttle({ default: throttlePolicies.administrationMutation })
  @ApiOperation({
    summary: 'Delete user',
    description:
      'Sets a user account status to deleted using expected_version and a controlled reason. Historical profile fields and relationships are preserved; email is replaced with an internal tombstone address, and credentials, sessions, contacts, and avatar are removed. Stale actions return 409 before cleanup. Soft deletion, durable avatar cleanup intent, and the success audit share the transaction; identical keyed deletion retries replay the original bodyless 204.',
  })
  @ApiForbiddenResponse({
    description:
      'The actor lacks deletion permission or cannot manage this account.',
  })
  @ApiConflictResponse({
    description:
      'Stale expected_version, changed keyed payload, or overlapping keyed request.',
  })
  @ApiUnprocessableEntityResponse({
    description: 'A valid expected_version and reason_code are required.',
  })
  @EntityIdParam
  @ApiNoContentResponse({
    description: 'User account deleted successfully.',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiNotFoundResponse({
    description: 'No user account was found for the provided ID.',
  })
  @Permissions(
    PERMISSION_MATRIX[PermissionDomain.USER_ADMINISTRATION].DELETE_USERS,
  )
  public async removeUserById(
    @CurrentUser() actor: UserEntity,
    @Param('id', NanoIdParamPipe) id: string,
    @Body() dto: UserAdministrationActionDto,
  ): Promise<void> {
    return this.svc.removeUser(actor, id, dto);
  }
}
