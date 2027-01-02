import {
  AccountManagementPermissions,
  AuditPermissions,
  SystemPermissions,
  UserAdministrationPermissions,
} from '@/config/permissions.config';
import { PermissionEntity } from '@/modules/domain/identity/entities/permission.entity';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';
import { EntityManager, In, Repository } from 'typeorm';
import {
  Seeder,
  SeederResult,
} from '@/modules/system/seeder/types/seeder.types';

export enum ROLE_KEYS {
  USER = 'user',
  ADMINISTRATOR = 'administrator',
  SYSTEM_ADMINISTRATOR = 'system-administrator',
}

export type RoleSeed = {
  key: ROLE_KEYS;
  label: string;
  description: string;
  protected: boolean;
  permissions: string[];
};

export const ROLES_SEED: RoleSeed[] = [
  {
    key: ROLE_KEYS.SYSTEM_ADMINISTRATOR,
    label: 'System Administrator',
    description:
      'Full system access. Bypasses all permission checks through override capability.',
    protected: true,
    permissions: [SystemPermissions.HAS_ALL_PERMISSIONS],
  },
  {
    key: ROLE_KEYS.ADMINISTRATOR,
    label: 'Administrator',
    description: 'Administrative access to manage users and retained activity.',
    protected: true,
    permissions: [
      UserAdministrationPermissions.CREATE_USERS,
      UserAdministrationPermissions.READ_USERS,
      UserAdministrationPermissions.UPDATE_USERS,
      UserAdministrationPermissions.REVOKE_USER_SESSIONS,
      UserAdministrationPermissions.READ_ADMINISTRATION_USER_ACTIVITY,
      AuditPermissions.SEARCH_AUDIT,
      AuditPermissions.READ_AUDIT_DETAIL,
    ],
  },
  {
    key: ROLE_KEYS.USER,
    label: 'User',
    description: 'Default role assigned to active user accounts.',
    protected: false,
    permissions: [
      AccountManagementPermissions.UPDATE_ACCOUNT,
      AccountManagementPermissions.DELETE_ACCOUNT,
      AccountManagementPermissions.READ_CURRENT_USER_ACTIVITY,
    ],
  },
];

export class RoleSeeder implements Seeder {
  public readonly name: string = RoleSeeder.name;
  public readonly order: number = 40;

  public async run(manager: EntityManager): Promise<SeederResult> {
    const roleRepository: Repository<RoleEntity> =
      manager.getRepository(RoleEntity);

    const permissionRepository: Repository<PermissionEntity> =
      manager.getRepository(PermissionEntity);

    let created = 0;
    let skipped = 0;

    for (const seed of ROLES_SEED) {
      const existingRole: RoleEntity | null = await roleRepository.findOne({
        where: { key: seed.key },
      });

      const permissions: PermissionEntity[] = await permissionRepository.find({
        where: {
          key: In([...seed.permissions]),
        },
      });

      this.assertAllPermissionsExist(seed.key, seed.permissions, permissions);

      if (existingRole) {
        const assignedPermissionKeys = new Set(
          existingRole.permissions?.map((permission) => permission.key) ?? [],
        );
        const missingPermissions = permissions.filter(
          (permission) => !assignedPermissionKeys.has(permission.key),
        );

        const requiresProtection = seed.protected && !existingRole.protected;

        if (requiresProtection || missingPermissions.length > 0) {
          const updatedRole = roleRepository.create({
            ...existingRole,
            protected: existingRole.protected || seed.protected,
            permissions: [
              ...(existingRole.permissions ?? []),
              ...missingPermissions,
            ],
          });

          await roleRepository.save(updatedRole);
        }

        skipped += 1;
        continue;
      }

      const role: RoleEntity = roleRepository.create({
        key: seed.key,
        label: seed.label,
        description: seed.description ?? null,
        protected: seed.protected,
        permissions,
      });

      await roleRepository.save(role);

      created += 1;
    }

    return { created, skipped };
  }

  private assertAllPermissionsExist(
    roleKey: string,
    expectedPermissionKeys: readonly string[],
    permissions: PermissionEntity[],
  ): void {
    const foundPermissionKeys = new Set(
      permissions.map((permission: PermissionEntity) => permission.key),
    );

    const missingPermissionKeys = expectedPermissionKeys.filter(
      (key: string) => !foundPermissionKeys.has(key),
    );

    if (missingPermissionKeys.length === 0) return;

    throw new Error(
      `Role seed "${roleKey}" references missing permissions: ${missingPermissionKeys.join(
        ', ',
      )}`,
    );
  }
}
