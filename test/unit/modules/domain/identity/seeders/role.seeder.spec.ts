import type { EntityManager, FindOperator } from 'typeorm';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';
import {
  AuditPermissions,
  UserAdministrationPermissions,
} from '@/config/permissions.config';
import { PERMISSIONS_SEED } from '@/modules/domain/identity/seeders/permission.seeder';
import {
  ROLE_KEYS,
  ROLES_SEED,
  RoleSeeder,
} from '@/modules/domain/identity/seeders/role.seeder';

describe('identity role grants', () => {
  it('defines manage_protected_accounts without granting it directly to any role', () => {
    const key = UserAdministrationPermissions.MANAGE_PROTECTED_ACCOUNTS;

    expect(key).toBe('manage_protected_accounts');
    expect(
      PERMISSIONS_SEED.filter((permission) => permission.key === key),
    ).toHaveLength(1);
    for (const role of ROLES_SEED) expect(role.permissions).not.toContain(key);
  });

  it('grants revoke_user_sessions directly only to Administrator', () => {
    const key = UserAdministrationPermissions.REVOKE_USER_SESSIONS;

    expect(key).toBe('revoke_user_sessions');
    expect(
      PERMISSIONS_SEED.filter((permission) => permission.key === key),
    ).toHaveLength(1);
    expect(
      ROLES_SEED.filter((role) => role.permissions.includes(key)).map(
        (role) => role.key,
      ),
    ).toEqual([ROLE_KEYS.ADMINISTRATOR]);
  });

  it.each(['create_users', 'update_users'])(
    'omits retired permission %s from fresh seeds',
    (key) => {
      expect(
        PERMISSIONS_SEED.map((permission) => permission.key),
      ).not.toContain(key);
      for (const role of ROLES_SEED)
        expect(role.permissions).not.toContain(key);
    },
  );

  it('grants only the intended permissions to Administrator', () => {
    const administrator = ROLES_SEED.find(
      (role) => role.key === ROLE_KEYS.ADMINISTRATOR,
    );

    expect(administrator?.permissions).toEqual([
      UserAdministrationPermissions.READ_USERS,
      UserAdministrationPermissions.REVOKE_USER_SESSIONS,
      UserAdministrationPermissions.READ_ADMINISTRATION_USER_ACTIVITY,
      AuditPermissions.SEARCH_AUDIT,
      AuditPermissions.READ_AUDIT_DETAIL,
    ]);
  });
});

describe('RoleSeeder', () => {
  const setup = () => {
    type StoredRole = {
      key: string;
      protected: boolean;
      permissions: { key: string }[];
    };

    const roles = new Map<string, StoredRole>();
    const roleRepository = {
      findOne: jest.fn(
        ({ where }: { where: { key: string } }) => roles.get(where.key) ?? null,
      ),
      create: jest.fn((role: StoredRole) => role),
      save: jest.fn((role: StoredRole) => roles.set(role.key, role)),
    };
    const permissionRepository = {
      find: jest.fn(({ where }: { where: { key: FindOperator<string[]> } }) =>
        PERMISSIONS_SEED.filter(({ key }) => where.key.value.includes(key)),
      ),
    };
    const manager = {
      getRepository: (entity: unknown) =>
        entity === RoleEntity ? roleRepository : permissionRepository,
    } as unknown as EntityManager;

    return {
      roles,
      roleRepository,
      permissionRepository,
      run: () => new RoleSeeder().run(manager),
    };
  };

  it('protects both administrator roles on creation and skips unchanged roles on repeat runs', async () => {
    const { roles, roleRepository, run } = setup();

    await run();
    expect(roles.get(ROLE_KEYS.ADMINISTRATOR)?.protected).toBe(true);
    expect(roles.get(ROLE_KEYS.SYSTEM_ADMINISTRATOR)?.protected).toBe(true);
    expect(roles.get(ROLE_KEYS.USER)?.protected).toBe(false);

    roleRepository.save.mockClear();
    await run();
    expect(roleRepository.save).not.toHaveBeenCalled();
  });

  it('restores protection even when all baseline permissions are present', async () => {
    const { roles, roleRepository, run } = setup();
    await run();
    const admin = roles.get(ROLE_KEYS.ADMINISTRATOR)!;
    const system = roles.get(ROLE_KEYS.SYSTEM_ADMINISTRATOR)!;
    admin.protected = false;
    system.protected = false;
    admin.permissions.push({ key: 'custom_permission' });

    roleRepository.save.mockClear();
    await run();

    expect(roleRepository.save).toHaveBeenCalledTimes(2);
    expect(roles.get(admin.key)).toEqual({ ...admin, protected: true });
    expect(roles.get(system.key)).toEqual({ ...system, protected: true });
  });

  it('preserves manual protection and extra grants while restoring missing permissions', async () => {
    const { roles, run } = setup();
    await run();
    const user = roles.get(ROLE_KEYS.USER)!;
    const baseline = [...user.permissions];
    user.protected = true;
    user.permissions = [{ key: 'custom_permission' }];

    await run();

    expect(roles.get(user.key)).toEqual({
      ...user,
      permissions: [...user.permissions, ...baseline],
    });
  });

  it('rejects missing permission references before saving the affected role', async () => {
    const { permissionRepository, roleRepository, run } = setup();
    permissionRepository.find.mockReturnValueOnce([]);

    await expect(run()).rejects.toThrow(
      'references missing permissions: has_all_permissions',
    );
    expect(roleRepository.save).not.toHaveBeenCalled();
  });
});
