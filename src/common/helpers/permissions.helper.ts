import {
  type PermissionsKey,
  SystemPermissions,
} from '@/config/permissions.config';

type UserWithRoles = {
  roles?: readonly {
    permissions?: readonly { key: string }[];
  }[];
};

export function getUserPermissions(user: UserWithRoles): ReadonlySet<string> {
  const permissions = new Set<string>();

  for (const role of user.roles ?? []) {
    for (const permission of role.permissions ?? []) {
      permissions.add(permission.key);
    }
  }

  return permissions;
}

export function hasPermission(
  permissions: ReadonlySet<string>,
  required: PermissionsKey,
): boolean {
  return (
    permissions.has(SystemPermissions.HAS_ALL_PERMISSIONS) ||
    permissions.has(required)
  );
}

export function hasAnyPermission(
  permissions: ReadonlySet<string>,
  required: readonly PermissionsKey[],
): boolean {
  return required.some((permission) => hasPermission(permissions, permission));
}
