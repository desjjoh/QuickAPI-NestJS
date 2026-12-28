import { applicationManager } from '@/common/helpers/transaction.helper';
import { BadRequestException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';

import {
  ACCOUNT_STATUS_KEYS,
  AccountStatusKey,
} from '@/config/statuses.config';
import { ROLE_KEYS } from '@/modules/domain/identity/seeders/role.seeder';

import { UserEntity } from '../entities/user.entity';
import { UserRepository } from '../repositories/user.repository';
import { IdentityReferenceService } from './identity-reference.service';
import { RefreshService } from './refresh.service';
import { UserService } from './user.service';

@Injectable()
export class UserAdministrationService {
  public constructor(
    private readonly users: UserService,
    private readonly userRepo: UserRepository,
    private readonly references: IdentityReferenceService,
    private readonly sessions: RefreshService,
  ) {}

  public async updateUserStatusByKey(
    user: UserEntity,
    key: AccountStatusKey,
    manager: EntityManager = applicationManager(this.userRepo.manager),
  ): Promise<UserEntity> {
    if (key === ACCOUNT_STATUS_KEYS.DELETED)
      throw new BadRequestException(
        'Use account deletion to remove access and credentials.',
      );
    const status = await this.references.getAccountStatus(key, manager);
    const updated = await this.users.updateUser(
      user,
      { status: { id: status.id } },
      {},
      manager,
    );

    await this.sessions.incrementTokenVersion(user.id, manager);

    return updated;
  }

  public async addUserRoleByKey(
    user: UserEntity,
    key: ROLE_KEYS,
    manager: EntityManager = applicationManager(this.userRepo.manager),
  ): Promise<UserEntity> {
    const role = await this.references.getRole(key, manager);

    if (user.roles?.some((existingRole) => existingRole.key === role.key))
      return user;

    return this.users.updateUser(
      user,
      { roles: [...(user.roles ?? []), role] },
      {},
      manager,
    );
  }
}
