import { repositoryFixture } from '@/../test/helpers/repository.fixture';
import { UserRepository } from '@/modules/domain/identity/repositories/user.repository';
import { BadRequestException } from '@nestjs/common';

import { ACCOUNT_STATUS_KEYS } from '@/config/statuses.config';
import { ROLE_KEYS } from '@/modules/domain/identity/seeders/role.seeder';

import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { UserAdministrationService } from '@/modules/domain/identity/services/user-administration.service';

describe('UserAdministrationService', () => {
  const user = {
    id: 'user-1',
    administration_version: 1,
    roles: [{ id: 'old-role', key: 'old' }],
  };
  const manager = {};
  const repository = { manager };
  const users = { updateUser: jest.fn() };
  const references = {
    getAccountStatus: jest.fn(),
    getRole: jest.fn(),
  };
  const sessions = { incrementTokenVersion: jest.fn() };
  let service: UserAdministrationService;

  beforeEach(() => {
    jest.resetAllMocks();
    users.updateUser.mockResolvedValue({ ...user, status: { id: 'active' } });
    references.getAccountStatus.mockResolvedValue({ id: 'active' });
    references.getRole.mockResolvedValue({
      id: 'new-role',
      key: ROLE_KEYS.USER,
    });
    service = new UserAdministrationService(
      users as never,
      repositoryFixture(repository, UserRepository, UserEntity) as never,
      references as never,
      sessions as never,
    );
  });

  it('updates status by key and invalidates active session versions', async () => {
    await service.updateUserStatusByKey(
      user as never,
      ACCOUNT_STATUS_KEYS.ACTIVE,
      manager as never,
    );

    expect(references.getAccountStatus).toHaveBeenCalledWith(
      ACCOUNT_STATUS_KEYS.ACTIVE,
      manager,
    );
    expect(users.updateUser).toHaveBeenCalledWith(
      user,
      { status: { id: 'active' } },
      {},
      manager,
    );
    expect(sessions.incrementTokenVersion).toHaveBeenCalledWith(
      'user-1',
      manager,
    );
  });

  it('requires dedicated deletion rather than assigning the deleted status', async () => {
    await expect(
      service.updateUserStatusByKey(user as never, ACCOUNT_STATUS_KEYS.DELETED),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(users.updateUser).not.toHaveBeenCalled();
  });

  it('adds a seeded role without mutating the caller role array', async () => {
    const rolesBefore = [...user.roles];

    await service.addUserRoleByKey(
      user as never,
      ROLE_KEYS.USER,
      manager as never,
    );

    expect(users.updateUser).toHaveBeenCalledWith(
      user,
      {
        roles: [...rolesBefore, { id: 'new-role', key: ROLE_KEYS.USER }],
      },
      {},
      manager,
    );
    expect(user.roles).toEqual(rolesBefore);
  });

  it('returns the caller unchanged when it already has the role', async () => {
    const assigned = {
      ...user,
      roles: [{ id: 'new-role', key: ROLE_KEYS.USER }],
    };

    await expect(
      service.addUserRoleByKey(assigned as never, ROLE_KEYS.USER),
    ).resolves.toBe(assigned);
    expect(users.updateUser).not.toHaveBeenCalled();
  });
});
