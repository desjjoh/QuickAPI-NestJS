import { ForbiddenException } from '@nestjs/common';
import {
  SystemPermissions,
  UserAdministrationPermissions,
} from '@/config/permissions.config';
import {
  assertCanManageUser,
  canManageUser,
  isProtectedAccount,
  isSystemAdministrator,
} from '@/modules/domain/identity/policies/user-administration.policy';
import { ROLE_KEYS } from '@/modules/domain/identity/seeders/role.seeder';
import { userFixture } from '@/../test/helpers/identity.fixtures';

const regular = { key: ROLE_KEYS.USER, protected: false };
const administrator = { key: ROLE_KEYS.ADMINISTRATOR, protected: true };
const system = { key: ROLE_KEYS.SYSTEM_ADMINISTRATOR, protected: true };
const custom = { key: 'custom-role', protected: true };

function actorWith(key: string) {
  return userFixture({
    id: 'actor',
    roles: [regular, { permissions: [{ key }] }],
  });
}

const admin = actorWith(UserAdministrationPermissions.REVOKE_USER_SESSIONS);
const manager = actorWith(
  UserAdministrationPermissions.MANAGE_PROTECTED_ACCOUNTS,
);
const systemAdmin = userFixture({
  id: 'system-actor',
  roles: [
    {
      ...system,
      permissions: [{ key: SystemPermissions.HAS_ALL_PERMISSIONS }],
    },
  ],
});

describe('isProtectedAccount', () => {
  it('uses the protection flag on any role regardless of its key', () => {
    expect(isProtectedAccount(userFixture({ roles: [regular] }))).toBe(false);
    expect(isProtectedAccount(userFixture({ roles: [regular, custom] }))).toBe(
      true,
    );
  });
});

describe('isSystemAdministrator', () => {
  it('distinguishes the system role from other protected roles', () => {
    expect(isSystemAdministrator(userFixture({ roles: [administrator] }))).toBe(
      false,
    );
    expect(
      isSystemAdministrator(userFixture({ roles: [regular, system] })),
    ).toBe(true);
  });
});

describe('canManageUser', () => {
  it('evaluates target protection independently of action permissions', () => {
    const target = userFixture({ roles: [regular, custom] });
    expect(canManageUser(admin, userFixture({ roles: [regular] }))).toBe(true);
    expect(canManageUser(admin, target)).toBe(false);
    expect(canManageUser(manager, target)).toBe(true);
    expect(canManageUser(systemAdmin, target)).toBe(true);
    expect(canManageUser(systemAdmin, systemAdmin)).toBe(false);
    expect(canManageUser(systemAdmin, userFixture({ roles: [system] }))).toBe(
      false,
    );
  });

  it('marks incomplete targets unavailable without interrupting directory reads', () => {
    const target = userFixture({ roles: undefined });
    expect(canManageUser(systemAdmin, target)).toBe(false);
    expect(() => isProtectedAccount(target)).toThrow(ForbiddenException);
    expect(() => isSystemAdministrator(target)).toThrow(ForbiddenException);
  });
});

describe('assertCanManageUser', () => {
  it('allows an ordinary target', () => {
    expect(() =>
      assertCanManageUser(admin, userFixture({ roles: [regular] })),
    ).not.toThrow();
  });

  it('denies self-management by ID even with the system override', () => {
    const target = userFixture({ id: systemAdmin.id, roles: [regular] });
    expect(() => assertCanManageUser(systemAdmin, target)).toThrow(
      ForbiddenException,
    );
  });

  it.each([administrator, custom])(
    'protects accounts holding the $key role',
    (role) => {
      const target = userFixture({ roles: [regular, role] });
      expect(() => assertCanManageUser(admin, target)).toThrow(
        ForbiddenException,
      );
      expect(() => assertCanManageUser(manager, target)).not.toThrow();
      expect(() => assertCanManageUser(systemAdmin, target)).not.toThrow();
    },
  );

  it('denies a protected target when the actor has no grants', () => {
    const actor = userFixture({ id: 'actor' });
    const target = userFixture({ roles: [administrator] });
    expect(() => assertCanManageUser(actor, target)).toThrow(
      ForbiddenException,
    );
  });

  it.each([admin, manager, systemAdmin])(
    'always denies a System Administrator target (case %#)',
    (actor) => {
      const target = userFixture({ roles: [regular, system] });
      expect(() => assertCanManageUser(actor, target)).toThrow(
        ForbiddenException,
      );
    },
  );

  it('protects the system role even if its flag is incorrectly disabled', () => {
    const target = userFixture({ roles: [{ ...system, protected: false }] });
    expect(() => assertCanManageUser(systemAdmin, target)).toThrow(
      ForbiddenException,
    );
  });

  it.each([
    { roles: undefined },
    { roles: [regular, { key: ROLE_KEYS.ADMINISTRATOR }] },
    { roles: [{ protected: false }] },
  ])('denies incomplete target role data (case %#)', (overrides) => {
    expect(() =>
      assertCanManageUser(systemAdmin, userFixture(overrides)),
    ).toThrow(ForbiddenException);
  });
});
