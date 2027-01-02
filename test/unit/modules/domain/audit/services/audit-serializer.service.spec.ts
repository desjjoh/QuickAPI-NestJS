import { DataSource } from 'typeorm';
import dataSource from '@/database/typeorm.datasource';
import { AuditSerializerService } from '@/modules/domain/audit/services/audit-serializer.service';
import { AccountTokenEntity } from '@/modules/domain/identity/entities/account-token.entity';
import { RegistrationTokenEntity } from '@/modules/domain/identity/entities/registration-token.entity';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { CountryEntity } from '@/modules/domain/library/entities/country.entity';
import { EmailIntentEntity } from '@/modules/system/email/entities/email-intent.entity';
import { IdempotencyEntity } from '@/modules/system/idempotency/entities/idempotency.entity';

// Build the real mappings in memory without starting a connection or running migrations.
class MetadataSource extends DataSource {
  public prepare() {
    return this.buildMetadatas();
  }
}

describe(AuditSerializerService.name, () => {
  const source = new MetadataSource({ ...dataSource.options, migrations: [] });
  const serializer = new AuditSerializerService(source);

  beforeAll(async () => {
    await source.prepare();
  });

  it('expands mapped one-to-one and embedded fields and stops at reference IDs', () => {
    const user = Object.assign(new UserEntity(), {
      id: 'user',
      createdAt: new Date('2026-04-01T08:00:00Z'),
      identity: { email: 'pat@example.test', password: 'secret' },
      metadata: { mfa_enabled: false, last_changed_password: null },
      status: { id: 'active', label: 'Active' },
      profile: {
        id: 'profile',
        name: { first: 'Pat', last: 'Person', preferred: null },
        personal: { bio: '', dob: '1990-01-01', gender: { id: 'gender' } },
        region: { country: { id: 'CA' }, timezone: { id: 'Toronto' } },
        media: { avatar: { id: 'avatar', storage_key: 'internal' } },
        contact: {
          phone: {
            id: 'phone',
            phone_calling_code: '+1',
            country: { id: 'CA' },
          },
          address: {
            id: 'address',
            city: 'Ottawa',
            postal_code: 'K1A 0B1',
            region: { id: 'ON' },
          },
        },
      },
      unmapped: 'ignore',
    });
    Object.assign(user.profile, { user });
    Object.assign(user.profile.contact.address, { profile: user.profile });

    const snapshot = serializer.serialize(user);
    expect(snapshot).toEqual({
      id: 'user',
      createdAt: '2026-04-01T08:00:00.000Z',
      identity: { email: 'pat@example.test', password: '[REDACTED]' },
      metadata: { mfa_enabled: false, last_changed_password: null },
      status: 'active',
      profile: {
        id: 'profile',
        user: 'user',
        name: { first: 'Pat', last: 'Person', preferred: null },
        personal: { bio: '', dob: '1990-01-01', gender: 'gender' },
        region: { country: 'CA', timezone: 'Toronto' },
        media: { avatar: 'avatar' },
        contact: {
          phone: { id: 'phone', phone_calling_code: '+1', country: 'CA' },
          address: {
            id: 'address',
            city: 'Ottawa',
            postal_code: 'K1A 0B1',
            region: 'ON',
            profile: 'profile',
          },
        },
      },
    });
    expect(user.identity.password).toBe('secret');
    Object.assign(user.profile.name, { first: 'Updated' });
    expect(snapshot).toHaveProperty('profile.name.first', 'Pat');
  });

  it('sorts and deduplicates relationship IDs without reordering the source or expanding collections', () => {
    const roles = [{ id: 'b', label: 'B' }, { id: 'a' }, { id: 'b' }];
    const user = Object.assign(new UserEntity(), {
      roles,
      sessions: [{ id: 's2', refresh: 'secret' }, { id: 's1' }],
      account_tokens: [],
    });
    const snapshot = serializer.serialize(user);
    expect(snapshot).toEqual({
      id: user.id,
      roles: ['a', 'b'],
      sessions: ['s1', 's2'],
      account_tokens: [],
    });
    expect(roles.map(({ id }) => id)).toEqual(['b', 'a', 'b']);
    expect(
      serializer.serialize(
        Object.assign(user, { roles: [...roles].reverse() }),
      ),
    ).toEqual(snapshot);
  });

  it('preserves nulls and skips unloaded relations without querying or invoking getters', () => {
    const user = Object.assign(new UserEntity(), { mfa_settings: null });
    const load = jest.fn(() => {
      throw new Error('lazy load');
    });
    Object.defineProperty(user, 'profile', { get: load });
    const query = jest.spyOn(source, 'query');
    try {
      expect(serializer.serialize(user)).toEqual({
        id: user.id,
        mfa_settings: null,
      });
      expect(load).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
      expect(source.isInitialized).toBe(false);
    } finally {
      query.mockRestore();
    }
  });

  it('uses @Type on plain registration JSON and keeps the profile detached', () => {
    const metadata = {
      password: 'secret',
      profile: { name: { first: 'Pat' } },
    };
    const token = Object.assign(new RegistrationTokenEntity(), {
      metadata,
      token_hash: 'secret',
      mfa_code_hash: 'secret',
    });
    const snapshot = serializer.serialize(token);
    metadata.profile.name.first = 'Changed';
    expect(snapshot).toEqual({
      id: token.id,
      token_hash: '[REDACTED]',
      mfa_code_hash: '[REDACTED]',
      metadata: { password: '[REDACTED]', profile: { name: { first: 'Pat' } } },
    });
  });

  it('keeps excluded fields visibly redacted across entity types', () => {
    const session = Object.assign(new UserSessionEntity(), {
      refresh: 'secret',
      token_version: 0,
    });
    const token = Object.assign(new AccountTokenEntity(), {
      token_hash: 'secret',
      mfa_code_hash: null,
    });
    expect(serializer.serialize(session)).toEqual({
      id: session.id,
      refresh: '[REDACTED]',
      token_version: 0,
    });
    expect(serializer.serialize(token)).toEqual({
      id: token.id,
      token_hash: '[REDACTED]',
      mfa_code_hash: '[REDACTED]',
    });
    expect(
      serializer.serialize(
        Object.assign(new EmailIntentEntity(), {
          ciphertext: 'secret',
          cancellation_scope: 'secret',
        }),
      ),
    ).toEqual({ ciphertext: '[REDACTED]', cancellation_scope: '[REDACTED]' });
    expect(
      serializer.serialize(
        Object.assign(new IdempotencyEntity(), {
          scope_hash: 'secret',
          fingerprint: 'secret',
        }),
      ),
    ).toEqual({ scope_hash: '[REDACTED]', fingerprint: '[REDACTED]' });
  });

  it('copies JSON arrays in their original order', () => {
    const groups = [3, 2, 3];
    const country = Object.assign(new CountryEntity(), {
      phone_format_groups: groups,
    });
    const snapshot = serializer.serialize(country);
    groups.push(4);
    expect(snapshot.phone_format_groups).toEqual([3, 2, 3]);
  });

  it('serializes a partial TypeORM entity without adding absent fields', () => {
    const user = source.getRepository(UserEntity).create({
      id: 'partial',
      identity: { email: 'pat@example.test' },
      status: { id: 'status' },
    });
    expect(serializer.serialize(user)).toStrictEqual({
      id: 'partial',
      identity: { email: 'pat@example.test' },
      status: 'status',
    });
  });

  it('handles cycles in JSON while preserving shared values and skipping accessors', () => {
    const shared = { active: true };
    const metadata: Record<string, unknown> = { left: shared, right: shared };
    metadata.self = metadata;
    Object.defineProperty(metadata, 'unloaded', {
      enumerable: true,
      get() {
        throw new Error('unexpected read');
      },
    });
    const token = Object.assign(new AccountTokenEntity(), { metadata });
    expect(serializer.serialize(token).metadata).toEqual({
      left: { active: true },
      right: { active: true },
      self: '[CIRCULAR]',
    });
  });

  it('rejects unmapped roots instead of copying arbitrary properties', () => {
    expect(() => serializer.serialize({ password: 'secret' })).toThrow();
  });
});
