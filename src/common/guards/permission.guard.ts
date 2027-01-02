import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { PermissionsKey } from '@/config/permissions.config';
import type { UserEntity } from '@/modules/domain/identity/entities/user.entity';

import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { hasProp } from '../helpers/object.helper';
import {
  getUserPermissions,
  hasAnyPermission,
} from '../helpers/permissions.helper';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions: PermissionsKey[] =
      this.reflector.get<PermissionsKey[]>(
        PERMISSIONS_KEY,
        context.getHandler(),
      ) || [];

    if (!requiredPermissions.length) return true;

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !hasProp(user, 'userEntity'))
      throw new UnauthorizedException('User object could not be found.');

    const permissions = getUserPermissions(user.userEntity as UserEntity);

    if (!hasAnyPermission(permissions, requiredPermissions))
      throw new ForbiddenException('Required permission not found.');

    return true;
  }
}
