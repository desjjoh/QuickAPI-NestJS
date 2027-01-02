import * as transactionContext from '@/common/helpers/transaction.helper';
import {
  NotFoundException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';

import {
  UserDto,
  type UserPaginationOptions,
} from '@/modules/domain/identity/models/user.model';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import {
  sessionFixture,
  userFixture,
} from '@/../test/helpers/identity.fixtures';
import {
  SystemPermissions,
  UserAdministrationPermissions,
} from '@/config/permissions.config';
import { ROLE_KEYS } from '@/modules/domain/identity/seeders/role.seeder';
import { ADMINISTRATION_REASON_CODES } from '@/config/administration.config';
import { UserAdminService } from '@/modules/api/v1/administration/service/users.service';
import { UserAdministrationSummaryDto } from '@/modules/api/v1/administration/models/user-summary.model';
import { TransactionLifecycle } from '@/common/helpers/transaction.helper';

describe('UserAdminService', () => {
  afterEach(() => jest.restoreAllMocks());

  const { DELETE_USERS, MANAGE_PROTECTED_ACCOUNTS } =
    UserAdministrationPermissions;
  const actorWith = (...keys: string[]) =>
    userFixture({
      id: 'administrator-1',
      roles: [{ permissions: keys.map((key) => ({ key })) }],
    });
  const actor = actorWith(DELETE_USERS);
  const administrator = { key: ROLE_KEYS.ADMINISTRATOR, protected: true };
  const systemAdmin = actorWith(SystemPermissions.HAS_ALL_PERMISSIONS);

  const setup = () => {
    const manager = {
      findOneOrFail: jest.fn().mockResolvedValue(userFixture()),
    };
    const lifecycle = new TransactionLifecycle();
    jest
      .spyOn(transactionContext, 'requireApplicationTransaction')
      .mockReturnValue({ manager: manager as never, lifecycle: lifecycle });
    const record = jest.fn().mockResolvedValue({});
    const audit = { capture: jest.fn(() => ({ record })), record };
    const refreshSvc = {
      findSessions: jest.fn().mockResolvedValue([]),
      revokeAllSessions: jest.fn().mockResolvedValue(undefined),
    };
    const userSvc = {
      lockByIdOrFail: jest.fn(async (id, mgr) => {
        const user = await mgr.findOneOrFail(Object, {
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
        if (user.status?.key === 'deleted')
          throw new NotFoundException('User not found.');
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
      refreshSvc,
      context,
      service: new UserAdminService(
        userSvc as never,
        userSvc as never,
        refreshSvc as never,
        audit as never,
        context as never,
      ),
    };
  };

  describe('revokeUserSessions', () => {
    const revoker = actorWith(
      UserAdministrationPermissions.REVOKE_USER_SESSIONS,
    );
    const dto = {
      expected_version: 1,
      reason_code: ADMINISTRATION_REASON_CODES.SECURITY_RESPONSE,
    };

    it.each(['active', 'locked', 'disabled'])(
      'revokes all sessions on an %s account and audits the change in the same transaction',
      async (status) => {
        const { service, userSvc, refreshSvc, audit, manager } = setup();
        const target = userFixture({ status: { key: status } });
        const sessions = [
          sessionFixture(),
          sessionFixture({ id: 'session-2' }),
        ];
        manager.findOneOrFail.mockResolvedValueOnce(target);
        refreshSvc.findSessions.mockResolvedValueOnce(sessions);

        await service.revokeUserSessions(revoker, target.id, dto);

        expect(userSvc.lockByIdOrFail).toHaveBeenCalledWith(target.id, manager);
        expect(refreshSvc.findSessions).toHaveBeenNthCalledWith(
          1,
          target.id,
          manager,
        );
        expect(refreshSvc.findSessions).toHaveBeenNthCalledWith(
          2,
          target.id,
          manager,
        );
        expect(refreshSvc.revokeAllSessions).toHaveBeenCalledTimes(1);
        expect(refreshSvc.revokeAllSessions).toHaveBeenCalledWith(
          target.id,
          undefined,
          manager,
        );
        expect(audit.capture.mock.invocationCallOrder[0]).toBeLessThan(
          refreshSvc.revokeAllSessions.mock.invocationCallOrder[0],
        );
        expect(
          refreshSvc.revokeAllSessions.mock.invocationCallOrder[0],
        ).toBeLessThan(refreshSvc.findSessions.mock.invocationCallOrder[1]);
        expect(audit.capture).toHaveBeenCalledWith(expect.any(UserEntity));
        expect(audit.capture).toHaveBeenCalledWith(
          expect.objectContaining({ id: target.id, sessions }),
        );
        expect(audit.record).toHaveBeenCalledTimes(1);
        expect(audit.record).toHaveBeenCalledWith(
          expect.objectContaining({
            id: target.id,
            sessions: [],
            status: { key: status },
            administration_version: 1,
          }),
          expect.objectContaining({
            domain: 'identity',
            event: 'identity.admin.user_sessions_revoked',
            actorType: 'admin',
            actorId: revoker.id,
            subjectId: target.id,
            resourceId: target.id,
            metadata: { reason_code: 'security_response' },
            meaningfulWithoutChanges: true,
          }),
          manager,
        );
        expect(userSvc.deleteUser).not.toHaveBeenCalled();
      },
    );

    it('audits an authorized request even when a protected account has no sessions', async () => {
      const { service, manager, audit, refreshSvc } = setup();
      manager.findOneOrFail.mockResolvedValueOnce(
        userFixture({ roles: [administrator] }),
      );

      await service.revokeUserSessions(systemAdmin, 'user-1', dto);

      expect(refreshSvc.revokeAllSessions).toHaveBeenCalledWith(
        'user-1',
        undefined,
        manager,
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ sessions: [] }),
        expect.objectContaining({ meaningfulWithoutChanges: true }),
        manager,
      );
    });

    it.each([
      {
        scenario: 'self',
        requester: revoker,
        target: userFixture({ id: revoker.id }),
        error: ForbiddenException,
      },
      {
        scenario: 'protected',
        requester: revoker,
        target: userFixture({ roles: [administrator] }),
        error: ForbiddenException,
      },
      {
        scenario: 'system administrator',
        requester: systemAdmin,
        target: userFixture({
          roles: [{ key: ROLE_KEYS.SYSTEM_ADMINISTRATOR, protected: true }],
        }),
        error: ForbiddenException,
      },
      {
        scenario: 'stale',
        requester: revoker,
        target: userFixture({ administration_version: 2 }),
        error: ConflictException,
      },
      {
        scenario: 'deleted',
        requester: revoker,
        target: userFixture({ status: { key: 'deleted' } }),
        error: NotFoundException,
      },
    ])(
      'rejects a $scenario target before reading or changing sessions',
      async ({ requester, target, error }) => {
        const { service, manager, audit, refreshSvc } = setup();
        manager.findOneOrFail.mockResolvedValueOnce(target);

        await expect(
          service.revokeUserSessions(requester, target.id, dto),
        ).rejects.toBeInstanceOf(error);
        expect(refreshSvc.findSessions).not.toHaveBeenCalled();
        expect(refreshSvc.revokeAllSessions).not.toHaveBeenCalled();
        expect(audit.capture).not.toHaveBeenCalled();
        expect(audit.record).not.toHaveBeenCalled();
      },
    );

    it('does not record success if revocation fails', async () => {
      const { service, refreshSvc, audit } = setup();
      const failure = new Error('revocation failed');
      refreshSvc.revokeAllSessions.mockRejectedValueOnce(failure);

      await expect(
        service.revokeUserSessions(revoker, 'user-1', dto),
      ).rejects.toBe(failure);
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('propagates audit failures to the transaction boundary', async () => {
      const { service, audit } = setup();
      const failure = new Error('audit failed');
      audit.record.mockRejectedValueOnce(failure);

      await expect(
        service.revokeUserSessions(revoker, 'user-1', dto),
      ).rejects.toBe(failure);
    });
  });

  it('converts paginated entities to DTOs and calculates pagination metadata', async () => {
    const { userSvc, service } = setup();
    const users = [
      userFixture(),
      userFixture({
        id: 'user-2',
        roles: [administrator],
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

    const result = await service.paginateUsers(actor, pageOptions);

    expect(userSvc.paginate).toHaveBeenCalledTimes(1);
    expect(userSvc.paginate).toHaveBeenCalledWith(pageOptions);
    expect(result.data).toHaveLength(2);
    expect(
      result.data.every((user) => user instanceof UserAdministrationSummaryDto),
    ).toBe(true);
    expect(result.data.map((user) => user.id)).toEqual(['user-1', 'user-2']);
    expect(result.data.map((user) => user.canManage)).toEqual([true, false]);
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

  it.each([
    {
      scenario: 'self-deletion',
      requester: userFixture({ id: 'user-1', roles: systemAdmin.roles }),
      target: userFixture(),
    },
    {
      scenario: 'a protected account without the extra grant',
      requester: actor,
      target: userFixture({ roles: [administrator] }),
    },
    {
      scenario: 'a System Administrator even with the system override',
      requester: systemAdmin,
      target: userFixture({
        roles: [{ key: ROLE_KEYS.SYSTEM_ADMINISTRATOR, protected: true }],
      }),
    },
    {
      scenario: 'missing target roles',
      requester: systemAdmin,
      target: userFixture({ roles: undefined }),
    },
  ])(
    'denies $scenario before checking the version or starting deletion',
    async ({ requester, target }) => {
      const { service, userSvc, manager, audit } = setup();
      manager.findOneOrFail.mockResolvedValueOnce(target);

      await expect(
        service.removeUser(requester, target.id, {
          expected_version: 2,
          reason_code: ADMINISTRATION_REASON_CODES.POLICY_ENFORCEMENT,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      expect(userSvc.lockByIdOrFail).toHaveBeenCalledWith(target.id, manager);
      expect(audit.capture).not.toHaveBeenCalled();
      expect(userSvc.deleteUser).not.toHaveBeenCalled();
      expect(userSvc.findIncludingDeletedOrFail).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    },
  );

  it.each([actorWith(DELETE_USERS, MANAGE_PROTECTED_ACCOUNTS), systemAdmin])(
    'allows protected account deletion with sufficient grants (case %#)',
    async (requester) => {
      const { service, userSvc, manager, lifecycle, audit } = setup();
      const target = userFixture({ roles: [administrator] });
      manager.findOneOrFail.mockResolvedValueOnce(target);

      await service.removeUser(requester, target.id, {
        expected_version: 1,
        reason_code: ADMINISTRATION_REASON_CODES.POLICY_ENFORCEMENT,
      });

      expect(userSvc.deleteUser).toHaveBeenCalledWith(
        target,
        manager,
        lifecycle,
      );
      expect(audit.record).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects stale deletions before mutating the user or recording an audit', async () => {
    const { service, userSvc, audit } = setup();
    await expect(
      service.removeUser(actor, 'user-1', {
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
      service.removeUser(actor, 'user-1', {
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
      expect.objectContaining({ id: 'user-1' }),
      expect.objectContaining({
        event: 'identity.admin.user_deleted',
        actorType: 'admin',
        actorId: 'administrator-1',
        subjectId: 'user-1',
        resourceId: 'user-1',
        metadata: expect.objectContaining({
          reason_code: 'policy_enforcement',
        }),
      }),
      manager,
    );
    const input = audit.record.mock.calls[0][1];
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
    await service.removeUser(actor, 'user-1', {
      expected_version: 1,
      reason_code: ADMINISTRATION_REASON_CODES.POLICY_ENFORCEMENT,
    });
    expect(audit.capture).toHaveBeenCalledWith(before);
    expect(audit.record).toHaveBeenCalledWith(
      after,
      expect.objectContaining({ resourceId: 'user-1' }),
      manager,
    );
  });
});
