import { instanceToPlain } from 'class-transformer';
import { AccountTokenEntity } from '@/modules/domain/identity/entities/account-token.entity';
import { RegistrationTokenEntity } from '@/modules/domain/identity/entities/registration-token.entity';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { EmailIntentEntity } from '@/modules/system/email/entities/email-intent.entity';
import { IdempotencyEntity } from '@/modules/system/idempotency/entities/idempotency.entity';

describe('entity serialization', () => {
  it('omits credentials from a user and populated token and session relations', () => {
    const user = Object.assign(new UserEntity(), {
      identity: { email: 'user@example.test', password: 'password-hash' },
      sessions: [
        Object.assign(new UserSessionEntity(), {
          refresh: 'refresh-hash',
          token_version: 2,
        }),
      ],
      account_tokens: [
        Object.assign(new AccountTokenEntity(), {
          token_hash: 'token-hash',
          mfa_code_hash: 'code-hash',
          failed_attempts: 1,
        }),
      ],
    });

    const result = instanceToPlain(user);
    expect(result.identity).toEqual({ email: user.identity.email });
    expect(result.sessions[0]).toMatchObject({ token_version: 2 });
    expect(result.sessions[0]).not.toHaveProperty('refresh');
    expect(result.account_tokens[0]).toMatchObject({ failed_attempts: 1 });
    expect(result.account_tokens[0]).not.toHaveProperty('token_hash');
    expect(result.account_tokens[0]).not.toHaveProperty('mfa_code_hash');
  });

  it('preserves registration profile data while excluding hashes from plain JSON metadata', () => {
    const profile = { name: { first: 'Pat', preferred: null } };
    const token = Object.assign(new RegistrationTokenEntity(), {
      token_hash: 'token-hash',
      mfa_code_hash: 'code-hash',
      metadata: {
        email: 'user@example.test',
        password: 'password-hash',
        profile,
      },
    });

    const result = instanceToPlain(token);
    expect(result).not.toHaveProperty('token_hash');
    expect(result).not.toHaveProperty('mfa_code_hash');
    expect(result.metadata).toEqual({ email: token.metadata.email, profile });
    expect(token.metadata.password).toBe('password-hash');
  });

  it('excludes encrypted delivery data and internal digests', () => {
    const delivery = Object.assign(new EmailIntentEntity(), {
      state: 'pending',
      ciphertext: 'ciphertext',
      cancellation_scope: 'scope',
    });
    const request = Object.assign(new IdempotencyEntity(), {
      operation: 'profile.update',
      scope_hash: 'scope-hash',
      fingerprint: 'request-hash',
    });

    expect(instanceToPlain(delivery)).toEqual({ state: 'pending' });
    expect(instanceToPlain(request)).toEqual({ operation: 'profile.update' });
  });
});
