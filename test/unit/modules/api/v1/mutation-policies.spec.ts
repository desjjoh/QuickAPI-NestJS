import { RequestMethod } from '@nestjs/common';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { v1Handlers } from '../../../../helpers/v1-handlers';
import { TransactionInterceptor } from '@/common/interceptors/transaction.interceptor';
import { IdempotencyInterceptor } from '@/common/interceptors/idempotency.interceptor';
import { SecurityTransactionInterceptor } from '@/common/interceptors/security-transaction.interceptor';
import { ProfileApiController } from '@/modules/api/v1/account/controllers/profile.controller';
import { PERMISSIONS_KEY } from '@/common/decorators/permissions.decorator';
import { UserAdministrationController } from '@/modules/api/v1/administration/controllers/users.controller';
import {
  AccountManagementPermissions,
  UserAdministrationPermissions,
} from '@/config/permissions.config';
import {
  IDEMPOTENCY_OPERATION,
  SECURITY_OPERATION,
} from '@/common/constants/request-operation.constants';

const mutations = v1Handlers.filter(({ method }) =>
  [
    RequestMethod.POST,
    RequestMethod.PUT,
    RequestMethod.PATCH,
    RequestMethod.DELETE,
  ].includes(method),
);

describe('HTTP mutation policy inventory', () => {
  it('requires the dedicated grant and replay operation for administrative session revocation', () => {
    const handler = UserAdministrationController.prototype.revokeUserSessions;

    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toEqual([
      UserAdministrationPermissions.REVOKE_USER_SESSIONS,
    ]);
    expect(Reflect.getMetadata(IDEMPOTENCY_OPERATION, handler)).toBe(
      'identity.administration.user.revoke_sessions',
    );
  });

  it('discovers the mounted mutation controllers', () => {
    expect(mutations.length).toBeGreaterThan(0);
  });

  it.each(mutations)(
    '$name declares a transaction boundary',
    ({ controller, handler }) => {
      const interceptors: unknown[] = [
        ...((Reflect.getMetadata(INTERCEPTORS_METADATA, controller) as
          | unknown[]
          | undefined) ?? []),
        ...((Reflect.getMetadata(INTERCEPTORS_METADATA, handler) as
          | unknown[]
          | undefined) ?? []),
      ];

      expect(
        interceptors.some(
          (interceptor) =>
            interceptor === TransactionInterceptor ||
            interceptor === IdempotencyInterceptor ||
            interceptor === SecurityTransactionInterceptor,
        ),
      ).toBe(true);
    },
  );

  it.each(mutations)(
    '$name does not mix credential security with response replay',
    ({ controller, handler }) => {
      const security =
        Reflect.getMetadata(SECURITY_OPERATION, handler) ??
        Reflect.getMetadata(SECURITY_OPERATION, controller);
      const replay =
        Reflect.getMetadata(IDEMPOTENCY_OPERATION, handler) ??
        Reflect.getMetadata(IDEMPOTENCY_OPERATION, controller);

      expect(Boolean(security && replay)).toBe(false);
    },
  );

  it.each(
    mutations.filter(({ controller }) => controller === ProfileApiController),
  )('$name consistently requires account-update permission', ({ handler }) => {
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler)).toContain(
      AccountManagementPermissions.UPDATE_ACCOUNT,
    );
  });

  it.each([
    ['updateProfile', 'identity.profile.personal_information.update'],
    ['updateCountry', 'identity.profile.country.update'],
    ['updateTimezone', 'identity.profile.timezone.update'],
  ] as const)(
    'protects profile setting %s with its own replay operation',
    (method, operation) => {
      expect(
        Reflect.getMetadata(
          IDEMPOTENCY_OPERATION,
          ProfileApiController.prototype[method],
        ),
      ).toBe(operation);
    },
  );
});
