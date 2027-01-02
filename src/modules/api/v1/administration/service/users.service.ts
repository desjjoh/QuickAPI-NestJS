import { requireApplicationTransaction } from '@/common/helpers/transaction.helper';
import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';

import {
  AuditActorType,
  AuditEventDomain,
  AuditResourceType,
  AuditSource,
  AuditSubjectType,
  IdentityAuditEvents,
} from '@/config/audit-events.config';

import { RequestContext } from '@/common/store/request-context.store';
import { PaginationMeta } from '@/common/models/pagination.model';

import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { UserPaginationOptions } from '@/modules/domain/identity/models/user.model';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { RefreshService } from '@/modules/domain/identity/services/refresh.service';
import { UserService } from '@/modules/domain/identity/services/user.service';
import { UserLifecycleService } from '@/modules/domain/identity/services/user-lifecycle.service';

import {
  UserAdministrationSummaryDto,
  UserAdministrationSummaryPageDto,
} from '../models/user-summary.model';
import { UserAdministrationActionDto } from '../models/user-action.model';
import { UserAdministrationDto } from '@/modules/domain/identity/models/user-administration.model';
import {
  assertCanManageUser,
  canManageUser,
} from '@/modules/domain/identity/policies/user-administration.policy';
import { assertUserAdministrationVersion } from '@/modules/domain/identity/policies/user-administration-version.policy';

@Injectable()
export class UserAdminService {
  public constructor(
    private readonly userSvc: UserService,
    private readonly lifecycle: UserLifecycleService,
    private readonly refreshSvc: RefreshService,
    private readonly audit: AuditService,
    private readonly context: RequestContext,
  ) {}

  public async paginateUsers(
    actor: UserEntity,
    pageOptions: UserPaginationOptions,
  ): Promise<UserAdministrationSummaryPageDto> {
    const [response, itemCount] = await this.userSvc.paginate(pageOptions);

    return new UserAdministrationSummaryPageDto(
      response.map(
        (user) =>
          new UserAdministrationSummaryDto(user, canManageUser(actor, user)),
      ),
      new PaginationMeta({ pageOptions, itemCount }),
    );
  }

  public async findUser(id: string): Promise<UserAdministrationDto> {
    return new UserAdministrationDto(await this.userSvc.findByIdOrFail(id));
  }

  public async revokeUserSessions(
    actor: UserEntity,
    id: string,
    dto: UserAdministrationActionDto,
  ): Promise<void> {
    const { manager } = requireApplicationTransaction();
    const user = await this.lockManagedUser(
      manager,
      actor,
      id,
      dto.expected_version,
    );
    const sessions = await this.refreshSvc.findSessions(id, manager);
    const audit = this.audit.capture(
      Object.assign(new UserEntity(), user, { sessions }),
    );

    // Never clear the administrator's refresh cookie.
    await this.refreshSvc.revokeAllSessions(id, undefined, manager);

    const remaining = await this.refreshSvc.findSessions(id, manager);

    await audit.record(
      Object.assign(new UserEntity(), user, { sessions: remaining }),
      {
        ...this.successInput(
          IdentityAuditEvents.ADMIN_USER_SESSIONS_REVOKED,
          id,
          dto.reason_code,
        ),
        meaningfulWithoutChanges: true,
      },
      manager,
    );
  }

  public async removeUser(
    actor: UserEntity,
    id: string,
    dto: UserAdministrationActionDto,
  ): Promise<void> {
    const { manager, lifecycle } = requireApplicationTransaction();
    const before = await this.lockManagedUser(
      manager,
      actor,
      id,
      dto.expected_version,
    );
    const audit = this.audit.capture(before);

    await this.lifecycle.deleteUser(before, manager, lifecycle);
    const after = await this.userSvc.findIncludingDeletedOrFail(id, manager);

    await audit.record(
      after,
      this.successInput(
        IdentityAuditEvents.ADMIN_USER_DELETED,
        id,
        dto.reason_code,
      ),
      manager,
    );
  }

  private async lockManagedUser(
    manager: EntityManager,
    actor: UserEntity,
    id: string,
    expectedVersion: number,
  ): Promise<UserEntity> {
    const user = await this.userSvc.lockByIdOrFail(id, manager);

    assertCanManageUser(actor, user);
    assertUserAdministrationVersion(user, expectedVersion);

    return user;
  }

  private successInput(
    event: IdentityAuditEvents,
    id: string,
    reasonCode: string,
  ) {
    const actorId = this.context.get('actorId') ?? null;

    return {
      domain: AuditEventDomain.IDENTITY,
      event,
      actorType: AuditActorType.ADMIN,
      actorId,
      subjectType: AuditSubjectType.USER,
      subjectId: id,
      resourceType: AuditResourceType.IDENTITY_USER,
      resourceId: id,
      source: AuditSource.HTTP,
      metadata: {
        reason_code: reasonCode,
      },
    };
  }
}
