import { DataSource } from 'typeorm';
import dataSource from '@/database/typeorm.datasource';
import { AuditDiffService } from '@/modules/domain/audit/services/audit-diff.service';
import { AuditSerializerService } from '@/modules/domain/audit/services/audit-serializer.service';
import { UserProfileEntity } from '@/modules/domain/identity/entities/profile.entity';
import { RegistrationTokenEntity } from '@/modules/domain/identity/entities/registration-token.entity';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { CountryEntity } from '@/modules/domain/library/entities/country.entity';

class MetadataSource extends DataSource {
  public prepare() {
    return this.buildMetadatas();
  }
}

describe(AuditDiffService.name, () => {
  const source = new MetadataSource({ ...dataSource.options, migrations: [] });
  const service = new AuditDiffService(source);
  const serializer = new AuditSerializerService(source);
  const redactedChange = { before: '[REDACTED]', after: '[REDACTED]' };

  beforeAll(async () => {
    await source.prepare();
  });

  function user(password = 'old-secret') {
    return Object.assign(new UserEntity(), {
      id: 'user-1',
      identity: { email: 'pat@example.test', password },
      profile: {
        id: 'profile-1',
        name: { first: 'Pat', preferred: null },
        region: { country: { id: 'CA' } },
      },
      status: { id: 'active' },
    });
  }

  it('detects a password-only change even when both public snapshots are identical', () => {
    const before = user();
    const after = user('new-secret');
    const result = service.diff(before, after);
    expect(result).toEqual({
      before: serializer.serialize(before),
      after: serializer.serialize(after),
      changes: { identity: { password: redactedChange } },
    });
    expect(result.before).toEqual(result.after);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(before.identity.password).toBe('old-secret');
    expect(after.identity.password).toBe('new-secret');
  });

  it('captures detached state before an in-place mutation and returns only changed paths', () => {
    const entity = user();
    const finish = service.captureBefore(entity);
    Object.assign(entity.profile.name, { preferred: 'P' });
    Object.assign(entity.profile.region, { country: { id: 'US' } });
    const result = finish(entity);
    Object.assign(entity.profile.name, { preferred: 'Later' });
    expect(result.before).toEqual(serializer.serialize(user()));
    expect(result.after).toHaveProperty('profile.name', {
      first: 'Pat',
      preferred: 'P',
    });
    expect(result.changes).toEqual({
      profile: {
        name: { preferred: { before: null, after: 'P' } },
        region: { country: { before: 'CA', after: 'US' } },
      },
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('keeps complete snapshots for a no-op without reporting unchanged secrets or dates', () => {
    const dated = () =>
      Object.assign(user(), { createdAt: new Date('2026-01-01T00:00:00Z') });
    const result = service.diff(dated(), dated());
    expect(result.before).toEqual(serializer.serialize(dated()));
    expect(result.after).toEqual(result.before);
    expect(result.changes).toEqual({});
  });

  it.each(['create', 'delete'])(
    'sanitizes entire embedded objects on %s',
    (operation) => {
      const entity = user();
      const creating = operation === 'create';
      const result = creating
        ? service.diff(null, entity)
        : service.diff(entity, null);
      const snapshot = serializer.serialize(entity);
      expect(result.before).toEqual(creating ? {} : snapshot);
      expect(result.after).toEqual(creating ? snapshot : {});
      expect(result.changes).toHaveProperty('identity', {
        before: creating ? null : snapshot.identity,
        after: creating ? snapshot.identity : null,
      });
      expect(JSON.stringify(result)).not.toContain('secret');
    },
  );

  it('compares excluded fields inside plain registration JSON and retains ordinary changes', () => {
    const registration = (value: string) =>
      Object.assign(new RegistrationTokenEntity(), {
        id: 'challenge',
        token_hash: 'same-secret',
        mfa_code_hash: value + '-secret',
        metadata: {
          password: value + '-secret',
          profile: { name: { first: value } },
        },
      });
    const result = service.diff(registration('Pat'), registration('Alex'));
    expect(result.changes).toEqual({
      mfa_code_hash: redactedChange,
      metadata: {
        password: redactedChange,
        profile: { name: { first: { before: 'Pat', after: 'Alex' } } },
      },
    });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(
      JSON.stringify(service.diff(null, registration('Pat'))),
    ).not.toContain('secret');
  });

  it('detects clearing a refresh token without exposing it or hiding ordinary security state', () => {
    const session = (refresh: string | null) =>
      Object.assign(new UserSessionEntity(), {
        id: 'session',
        refresh,
        active: refresh !== null,
        token_version: refresh ? 0 : 1,
      });
    const result = service.diff(session('old-secret'), session(null));
    expect(result.changes).toEqual({
      refresh: redactedChange,
      active: { before: true, after: false },
      token_version: { before: 0, after: 1 },
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('ignores relationship order and reports added and removed IDs for both collection types', () => {
    const member = (...ids: string[]) =>
      Object.assign(user(), {
        roles: ids.map((id) => ({ id })),
        sessions: ids.map((id) => ({ id, refresh: 'secret' })),
      });
    expect(
      service.diff(member('a', 'b'), member('b', 'a', 'b')).changes,
    ).toEqual({});
    const result = service.diff(member('b', 'a'), member('c', 'b'));
    const change = {
      before: ['a', 'b'],
      after: ['b', 'c'],
      added_ids: ['c'],
      removed_ids: ['a'],
    };
    expect(result.changes).toEqual({ roles: change, sessions: change });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('treats JSON arrays as ordered values rather than relationships', () => {
    const country = (groups: number[]) =>
      Object.assign(new CountryEntity(), {
        id: 'CA',
        phone_format_groups: groups,
      });
    const result = service.diff(country([3, 2]), country([2, 3]));
    expect(result.changes).toEqual({
      phone_format_groups: { before: [3, 2], after: [2, 3] },
    });
  });

  it('keeps concurrent captures independent and ignores circular back-references', () => {
    const first = user();
    const second = user('second-secret');
    Object.assign(first.profile, { user: first });
    const finishFirst = service.captureBefore(first);
    const finishSecond = service.captureBefore(second);
    Object.assign(first.identity, { password: 'new-secret' });
    expect(finishSecond(second).changes).toEqual({});
    expect(finishFirst(first).changes).toEqual({
      identity: { password: redactedChange },
    });
  });

  it('distinguishes a missing excluded field from a loaded null and redacts both directions', () => {
    const absent = Object.assign(new UserSessionEntity(), { id: 'session' });
    const cleared = Object.assign(new UserSessionEntity(), {
      id: 'session',
      refresh: null,
    });
    expect(service.diff(absent, cleared).changes).toEqual({
      refresh: { before: null, after: '[REDACTED]' },
    });
    expect(service.diff(cleared, absent).changes).toEqual({
      refresh: { before: '[REDACTED]', after: null },
    });
  });

  it('tracks the first addition and the final removal from a collection', () => {
    const empty = Object.assign(user(), { roles: [] });
    const assigned = Object.assign(user(), { roles: [{ id: 'role' }] });
    expect(service.diff(empty, assigned).changes).toEqual({
      roles: {
        before: [],
        after: ['role'],
        added_ids: ['role'],
        removed_ids: [],
      },
    });
    expect(service.diff(assigned, empty).changes).toEqual({
      roles: {
        before: ['role'],
        after: [],
        added_ids: [],
        removed_ids: ['role'],
      },
    });
  });

  it('redacts nested credentials when a populated one-to-one relationship is removed', () => {
    const before = Object.assign(new UserProfileEntity(), {
      id: 'profile',
      user: user(),
    });
    const after = Object.assign(new UserProfileEntity(), {
      id: 'profile',
      user: null,
    });
    const result = service.diff(before, after);
    expect(result.changes).toHaveProperty(
      'user.before.identity.password',
      '[REDACTED]',
    );
    expect(result.changes).toHaveProperty('user.after', null);
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('rejects unmapped inputs without a database connection', () => {
    expect(() => service.diff(user(), { password: 'unknown-secret' })).toThrow(
      /metadata/i,
    );
    expect(source.isInitialized).toBe(false);
  });
});
