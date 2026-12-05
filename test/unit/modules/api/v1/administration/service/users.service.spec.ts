import * as transactionContext from '@/common/helpers/transaction.helper';
import { NotFoundException, ConflictException } from '@nestjs/common';

import {
  UserDto,
  type UserPaginationOptions,
} from '@/modules/domain/identity/models/user.model';
import { userFixture } from '@/../test/helpers/identity.fixtures';
import { ADMINISTRATION_REASON_CODES } from '@/config/administration.config';
import { UserAdminService } from '@/modules/api/v1/administration/service/users.service';
import { UserAdministrationSummaryDto } from '@/modules/api/v1/administration/models/user-summary.model';
import { identityUserSnapshot } from '@/modules/domain/audit/snapshots/identity-audit.snapshot';
import { TransactionLifecycle } from '@/common/helpers/transaction.helper';

describe('UserAdminService', () => {
  afterEach(() => jest.restoreAllMocks());

  const setup = () => {
    const manager = {
      findOneOrFail: jest.fn().mockResolvedValue(userFixture()),
    };
    const lifecycle = new TransactionLifecycle();
    jest
      .spyOn(transactionContext, 'requireApplicationTransaction')
      .mockReturnValue({ manager: manager as never, lifecycle: lifecycle });
    const audit = { record: jest.fn().mockResolvedValue({}) };
    const userSvc = {
      lockByIdOrFail: jest.fn(async (id, mgr) => {
        const user = await mgr.findOneOrFail(Object, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (user.status?.key === 'deleted')
          throw new (await import('@nestjs/common')).NotFoundException(
            'User not found.',
          );
        return user;
      }),
      findIncludingDeletedOrFail: jest.fn((id, mgr) =>
        mgr.findOneOrFail(Object, { where: { id } }),
      ),
      transaction: jest.fn(async (callback) => callback(manager, lifecycle)),
      paginate: jest.fn(),
      findByIdOrFail: jest.fn(),
      deleteUser: jest.fn(),
    };
    const context = {
      get: jest.fn((key: string) =>
        key === 'actorId' ? 'administrator-1' : 'operation-1',
      ),
    };

    return {
      manager,
      lifecycle,
      audit,
      userSvc,
      context,
      service: new UserAdminService(
        userSvc as never,
        userSvc as never,
        audit as never,
        context as never,
      ),
    };
  };

  it('converts paginated entities to DTOs and calculates pagination metadata', async () => {
    const { userSvc, service } = setup();
    const users = [
      userFixture(),
      userFixture({
        id: 'user-2',
        identity: { email: 'second@example.test', password: 'hash' },
      }),
    ];
    const pageOptions = {
      page: 2,
      take: 2,
      search: 'person',
      order: 'ASC',
      sort: 'user.createdAt',
      skip: 2,
    } as UserPaginationOptions;
    userSvc.paginate.mockResolvedValue([users, 5]);

    const result = await service.paginateUsers(pageOptions);

    expect(userSvc.paginate).toHaveBeenCalledTimes(1);
    expect(userSvc.paginate).toHaveBeenCalledWith(pageOptions);
    expect(result.data).toHaveLength(2);
    expect(
      result.data.every((user) => user instanceof UserAdministrationSummaryDto),
    ).toBe(true);
    expect(result.data.map((user) => user.id)).toEqual(['user-1', 'user-2']);
    expect(result.meta).toEqual({
      page: 2,
      take: 2,
      itemCount: 5,
      pageCount: 3,
      hasPreviousPage: true,
      hasNextPage: true,
    });
  });

  it('finds a user by id and converts the entity to a DTO', async () => {
    const { userSvc, service } = setup();
    const lastChangedMfa = new Date('2026-01-02T03:04:05.000Z');
    const user = userFixture({
      metadata: {
        ...userFixture().metadata,
        last_changed_mfa: lastChangedMfa,
      },
    });

    userSvc.findByIdOrFail.mockResolvedValue(user);

    const result = await service.findUser('user-1');

    expect(userSvc.findByIdOrFail).toHaveBeenCalledTimes(1);
    expect(userSvc.findByIdOrFail).toHaveBeenCalledWith('user-1');
    expect(result).toBeInstanceOf(UserDto);
    expect(result.id).toBe(user.id);
    expect(result.metadata.lastChangedMfa).toBe(lastChangedMfa.toISOString());
    expect(result.metadata.deletedAt).toBeNull();
  });

  it('serializes the recorded deletion time into nullable user metadata', () => {
    const deletedAt = new Date('2026-10-11T14:30:00.123Z');
    const result = new UserDto(
      userFixture({
        metadata: { ...userFixture().metadata, deleted_at: deletedAt },
      }),
    );
    expect(result.metadata.deletedAt).toBe(deletedAt.toISOString());
  });

  it('propagates repository not-found errors when finding a user', async () => {
    const { userSvc, service } = setup();
    const error = new NotFoundException('User not found.');
    userSvc.findByIdOrFail.mockRejectedValue(error);

    await expect(service.findUser('missing-user')).rejects.toBe(error);
  });

  it('rejects stale deletions before mutating the user or recording an audit', async () => {
    const { service, userSvc, audit } = setup();
    await expect(
      service.removeUser('user-1', {
        expected_version: 2,
        reason_code: ADMINISTRATION_REASON_CODES.POLICY_ENFORCEMENT,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(userSvc.deleteUser).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('delegates user removal exactly once with the requested id', async () => {
    const { userSvc, service, audit, manager, lifecycle } = setup();
    userSvc.deleteUser.mockResolvedValue(undefined);

    await expect(
      service.removeUser('user-1', {
        expected_version: 1,
        reason_code: ADMINISTRATION_REASON_CODES.POLICY_ENFORCEMENT,
      }),
    ).resolves.toBeUndefined();

    expect(userSvc.deleteUser).toHaveBeenCalledTimes(1);
    expect(userSvc.deleteUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1' }),
      manager,
      lifecycle,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'identity.admin.user_deleted',
        actorType: 'admin',
        actorId: 'administrator-1',
        subjectId: 'user-1',
        resourceId: 'user-1',
        metadata: expect.objectContaining({
          reason_code: 'policy_enforcement',
        }),
        after: expect.objectContaining({ id: 'user-1' }),
        includeSnapshotContext: true,
      }),
      manager,
    );
    const input = audit.record.mock.calls[0][0];
    expect(input.actorId).toBe('administrator-1');
    expect(input.subjectId).toBe('user-1');
    expect(input.actorId).not.toBe(input.subjectId);
    expect(input).not.toHaveProperty('operationId');
    expect(input).not.toHaveProperty('idempotencyId');
    expect(input.metadata).not.toHaveProperty('operation_id');
  });

  it('captures before from the locked row and after from the persisted tombstone', async () => {
    const { service, audit, manager } = setup();
    const before = userFixture();
    const after = userFixture({
      status: { key: 'deleted' },
      metadata: { deleted_at: new Date('2026-10-11T12:00:00.123Z') },
    });
    manager.findOneOrFail
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    await service.removeUser('user-1', {
      expected_version: 1,
      reason_code: ADMINISTRATION_REASON_CODES.POLICY_ENFORCEMENT,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        before: identityUserSnapshot(before),
        after: identityUserSnapshot(after),
        includeSnapshotContext: true,
        resourceId: 'user-1',
      }),
      manager,
    );
  });
});
