import { UserProfileEntity } from '../entities/profile.entity';
import { RoleEntity } from '../entities/role.entity';
import { UserSessionEntity } from '../entities/session.entity';
import { AccountTokenEntity } from '../entities/account-token.entity';
import { RegistrationTokenEntity } from '../entities/registration-token.entity';
import { UserMfaSettingsEntity } from '../entities/mfa.entity';
import { UserPhoneEntity } from '../entities/phone.entity';
import { UserAddressEntity } from '../entities/address.entity';
import { Injectable } from '@nestjs/common';
import { Brackets, DataSource, EntityManager, Not } from 'typeorm';
import { ACCOUNT_STATUS_KEYS } from '@/config/statuses.config';

import { MutableDomainRepository } from '@/common/repositories/domain.repository';

import { UserEntity } from '../entities/user.entity';
import { UserPaginationOptions } from '../models/user.model';

@Injectable()
export class UserRepository extends MutableDomainRepository<UserEntity> {
  public constructor(dataSource: DataSource) {
    super(dataSource.getRepository(UserEntity));
  }

  public paginate(
    manager: EntityManager,
    pageOptions: UserPaginationOptions,
  ): Promise<[UserEntity[], number]> {
    const { sort, search, order, take, skip } = pageOptions;
    const sortByStatus = sort === 'status';
    const ordering = { [sortByStatus ? 'status.key' : sort]: order };

    if (sort !== 'user.identity.email') ordering['user.identity.email'] = order;

    const query = this.getRepository(manager)
      .createQueryBuilder('user')
      .leftJoin('user.profile', 'profile')
      .leftJoin('user.status', 'status')
      .leftJoin('user.roles', 'roles')
      .leftJoin('profile.media.avatar', 'avatar')
      .select([
        'user.id',
        'user.createdAt',
        'user.administration_version',
        'user.identity.email',
        'profile.id',
        'profile.name.first',
        'profile.name.last',
        'status.id',
        'status.key',
        'status.label',
        'roles.id',
        'roles.key',
        'roles.label',
        'roles.protected',
        'avatar.id',
        'avatar.storage_key',
      ])
      .where('status.key != :deletedStatus', {
        deletedStatus: ACCOUNT_STATUS_KEYS.DELETED,
      })
      .andWhere(
        new Brackets((query) =>
          query.where(
            "user.email like :query OR CONCAT(profile.name.first, ' ', profile.name.last) like :query",
            { query: `%${search}%` },
          ),
        ),
      );

    const {
      status,
      role,
      mfaEnabled,
      createdFrom,
      createdTo,
      lastSignInFrom,
      lastSignInTo,
    } = pageOptions;

    if (status?.length)
      query.andWhere('status.key IN (:...status)', { status });
    // Filter membership independently so the joined roles still include every assignment.
    if (role?.length)
      query.andWhereExists(
        manager
          .createQueryBuilder()
          .from('user_roles', 'membership')
          .innerJoin(RoleEntity, 'assigned', 'assigned.id = membership.role_id')
          .where('membership.user_id = user.id')
          .andWhere('assigned.key IN (:...role)', { role }),
      );
    if (mfaEnabled !== undefined)
      query.andWhere('user.metadata.mfa_enabled = :mfaEnabled', { mfaEnabled });
    if (createdFrom)
      query.andWhere('user.createdAt >= :createdFrom', { createdFrom });
    if (createdTo)
      query.andWhere('user.createdAt <= :createdTo', { createdTo });
    if (lastSignInFrom)
      query.andWhere('user.metadata.last_sign_in >= :lastSignInFrom', {
        lastSignInFrom,
      });
    if (lastSignInTo)
      query.andWhere('user.metadata.last_sign_in <= :lastSignInTo', {
        lastSignInTo,
      });

    // TypeORM's distinct page query needs the sort column in the selection.
    if (sort === 'fullname')
      query.addSelect(
        "CONCAT(profile.name.first, ' ', profile.name.last)",
        'fullname',
      );
    if (sort === 'user.metadata.last_sign_in') query.addSelect(sort);

    return query.orderBy(ordering).take(take).skip(skip).getManyAndCount();
  }

  public findAll(manager: EntityManager): Promise<UserEntity[]> {
    return this.getRepository(manager).find({
      where: { status: { key: Not(ACCOUNT_STATUS_KEYS.DELETED) } },
      order: { createdAt: 'ASC' },
    });
  }

  public async countForAdministration(
    manager: EntityManager,
    monthCutoffs: readonly Date[],
  ) {
    const query = this.getRepository(manager)
      .createQueryBuilder('user')
      .innerJoin('user.status', 'status')
      .select(
        'COUNT(CASE WHEN status.key != :deletedStatus THEN 1 END)',
        'total',
      )
      .addSelect(
        'COUNT(CASE WHEN status.key = :activeStatus THEN 1 END)',
        'eligibleUsers',
      )
      .addSelect(
        'COUNT(CASE WHEN status.key = :activeStatus AND user.metadata.mfa_enabled = TRUE THEN 1 END)',
        'enabledUsers',
      )
      .setParameters({
        activeStatus: ACCOUNT_STATUS_KEYS.ACTIVE,
        deletedStatus: ACCOUNT_STATUS_KEYS.DELETED,
      });

    const historicalAliases = monthCutoffs.map((cutoff, index) => {
      const alias = `monthTotal${index}`;
      const parameter = `monthCutoff${index}`;

      query
        .addSelect(
          `COUNT(CASE WHEN user.createdAt < :${parameter}
            AND (status.key != :deletedStatus OR user.metadata.deleted_at >= :${parameter})
            THEN 1 END)`,
          alias,
        )
        .setParameter(parameter, cutoff);

      return alias;
    });
    const counts = await query.getRawOne<Record<string, string>>();

    return {
      users: {
        total: Number(counts?.total ?? 0),
      },
      mfa: {
        enabledUsers: Number(counts?.enabledUsers ?? 0),
        eligibleUsers: Number(counts?.eligibleUsers ?? 0),
      },
      historicalTotals: historicalAliases.map((alias) =>
        Number(counts?.[alias] ?? 0),
      ),
    };
  }

  /** Includes tombstones only when explicitly requested for historical snapshots. */
  public findIncludingDeleted(
    manager: EntityManager,
    id: string,
  ): Promise<UserEntity | null> {
    return this.getRepository(manager).findOne({ where: { id } });
  }

  public findForUpdate(
    manager: EntityManager,
    id: string,
  ): Promise<UserEntity | null> {
    return this.getRepository(manager).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  public findByEmail(
    manager: EntityManager,
    email: string,
  ): Promise<UserEntity | null> {
    return this.getRepository(manager).findOne({
      // Deleted accounts have unique internal emails; their original email is reusable.
      where: { identity: { email } },
    });
  }

  public findByPhone(
    manager: EntityManager,
    phoneE164: string,
  ): Promise<UserEntity | null> {
    return this.getRepository(manager).findOne({
      where: {
        status: { key: Not(ACCOUNT_STATUS_KEYS.DELETED) },
        profile: { contact: { phone: { phone_e164: phoneE164 } } },
      },
    });
  }

  public findById(
    manager: EntityManager,
    id: string,
  ): Promise<UserEntity | null> {
    return this.getRepository(manager).findOne({
      where: { id, status: { key: Not(ACCOUNT_STATUS_KEYS.DELETED) } },
    });
  }

  public setStatus(manager: EntityManager, id: string, statusId: string) {
    return manager
      .createQueryBuilder()
      .relation(UserEntity, 'status')
      .of(id)
      .set(statusId);
  }

  public replaceRoles(
    manager: EntityManager,
    id: string,
    added: RoleEntity[],
    removed: RoleEntity[],
  ) {
    return manager
      .createQueryBuilder()
      .relation(UserEntity, 'roles')
      .of(id)
      .addAndRemove(added, removed);
  }

  public removeRoles(manager: EntityManager, id: string, roles: RoleEntity[]) {
    return manager
      .createQueryBuilder()
      .relation(UserEntity, 'roles')
      .of(id)
      .remove(roles);
  }

  public deleteSessions(manager: EntityManager, id: string) {
    return manager.delete(UserSessionEntity, { user: { id } });
  }

  public deleteAccountTokens(manager: EntityManager, id: string) {
    return manager.delete(AccountTokenEntity, { user: { id } });
  }

  public deleteRegistrationTokens(manager: EntityManager, email: string) {
    return manager.delete(RegistrationTokenEntity, { email });
  }

  public deleteMfaSettings(manager: EntityManager, id: string) {
    return manager.delete(UserMfaSettingsEntity, { user: { id } });
  }

  public deletePhonesForProfile(manager: EntityManager, id: string) {
    return manager.delete(UserPhoneEntity, { profile: { id } });
  }

  public deleteAddressesForProfile(manager: EntityManager, id: string) {
    return manager.delete(UserAddressEntity, { profile: { id } });
  }

  public deletePhone(manager: EntityManager, id: string) {
    return manager.delete(UserPhoneEntity, { id });
  }

  public deleteAddress(manager: EntityManager, id: string) {
    return manager.delete(UserAddressEntity, { id });
  }

  public clearAvatar(manager: EntityManager, profileId: string) {
    return manager.query(
      'UPDATE `user_profiles` SET `avatar_id` = NULL WHERE `id` = ?',
      [profileId],
    );
  }

  public detachAvatar(manager: EntityManager, profileId: string) {
    return manager.update(
      UserProfileEntity,
      { id: profileId },
      { media: { avatar: null } },
    );
  }
}
