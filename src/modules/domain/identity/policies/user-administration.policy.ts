import { ForbiddenException } from '@nestjs/common';
import {
  getUserPermissions,
  hasPermission,
} from '@/common/helpers/permissions.helper';
import { UserAdministrationPermissions } from '@/config/permissions.config';
import type { UserEntity } from '../entities/user.entity';
import { ROLE_KEYS } from '../seeders/role.seeder';

const unknownProtection = 'Account protection could not be verified.';

function accountProtection(user: UserEntity) {
  const { roles } = user;

  if (
    !Array.isArray(roles) ||
    roles.some((role) => !role?.key || typeof role.protected !== 'boolean')
  ) {
    return null;
  }

  return {
    protected: roles.some((role) => role.protected),
    systemAdministrator: roles.some(
      (role) => role.key === ROLE_KEYS.SYSTEM_ADMINISTRATOR,
    ),
  };
}

export function isProtectedAccount(user: UserEntity): boolean {
  const protection = accountProtection(user);

  if (!protection) throw new ForbiddenException(unknownProtection);

  return protection.protected;
}

export function isSystemAdministrator(user: UserEntity): boolean {
  const protection = accountProtection(user);

  if (!protection) throw new ForbiddenException(unknownProtection);

  return protection.systemAdministrator;
}

/** The route guard checks the action permission. This policy restricts its target. */
function managementDenial(
  actor: UserEntity,
  target: UserEntity,
): string | null {
  if (actor.id === target.id) return 'You cannot administer your own account.';

  const protection = accountProtection(target);

  if (!protection) return unknownProtection;
  if (protection.systemAdministrator)
    return 'System Administrator accounts cannot be managed.';

  if (
    protection.protected &&
    !hasPermission(
      getUserPermissions(actor),
      UserAdministrationPermissions.MANAGE_PROTECTED_ACCOUNTS,
    )
  ) {
    return 'You cannot manage protected accounts.';
  }

  return null;
}

export function canManageUser(actor: UserEntity, target: UserEntity): boolean {
  return managementDenial(actor, target) === null;
}

export function assertCanManageUser(
  actor: UserEntity,
  target: UserEntity,
): void {
  const denial = managementDenial(actor, target);

  if (denial) throw new ForbiddenException(denial);
}
