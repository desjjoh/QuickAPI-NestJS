import {
  getUserPermissions,
  hasPermission,
  hasAnyPermission,
} from '@/common/helpers/permissions.helper';
import {
  SystemPermissions,
  UserAdministrationPermissions,
} from '@/config/permissions.config';

const { READ_USERS, DELETE_USERS, MANAGE_PROTECTED_ACCOUNTS } =
  UserAdministrationPermissions;

describe('getUserPermissions', () => {
  it('collects unique permission keys across all roles', () => {
    const permissions = getUserPermissions({
      roles: [
        { permissions: [{ key: READ_USERS }] },
        {},
        { permissions: [{ key: READ_USERS }, { key: DELETE_USERS }] },
      ],
    });

    expect(permissions).toEqual(new Set([READ_USERS, DELETE_USERS]));
  });

  it('returns no grants when roles or permissions are absent', () => {
    expect(getUserPermissions({}).size).toBe(0);
    expect(getUserPermissions({ roles: [{}, { permissions: [] }] }).size).toBe(
      0,
    );
  });
});

describe('hasPermission', () => {
  it('checks an individual grant independently of other permissions', () => {
    const grants = new Set([MANAGE_PROTECTED_ACCOUNTS]);

    expect(hasPermission(grants, MANAGE_PROTECTED_ACCOUNTS)).toBe(true);
    expect(hasPermission(grants, DELETE_USERS)).toBe(false);
  });

  it('honours the system override', () => {
    expect(
      hasPermission(
        new Set([SystemPermissions.HAS_ALL_PERMISSIONS]),
        DELETE_USERS,
      ),
    ).toBe(true);
  });
});

describe('hasAnyPermission', () => {
  it('requires only one match and rejects unrelated grants', () => {
    const grants = new Set([READ_USERS]);

    expect(hasAnyPermission(grants, [DELETE_USERS, READ_USERS])).toBe(true);
    expect(
      hasAnyPermission(grants, [DELETE_USERS, MANAGE_PROTECTED_ACCOUNTS]),
    ).toBe(false);
  });

  it('honours the system override for multiple alternatives', () => {
    expect(
      hasAnyPermission(new Set([SystemPermissions.HAS_ALL_PERMISSIONS]), [
        READ_USERS,
        DELETE_USERS,
      ]),
    ).toBe(true);
  });
});
