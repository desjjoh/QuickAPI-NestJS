import { AuditUserDto } from '@/modules/domain/audit/models/audit-user.model';
import type { UserEntity } from '@/modules/domain/identity/entities/user.entity';

const user = {
  id: 'actor-1',
  identity: { email: 'actor@example.test' },
  profile: {
    name: { first: 'Pat', last: 'Person', preferred: ' Reader ' },
    media: {
      avatar: { id: 'avatar-1', storage_key: 'avatars/display.png' },
    },
  },
  status: { key: 'active', label: 'Active' },
};

describe('AuditUserDto', () => {
  it('only exposes display fields even when given a payload with sensitive extras', () => {
    const dto = new AuditUserDto({
      ...user,
      identity: { ...user.identity, password: 'hash' },
      roles: ['admin'],
      tokens: ['token'],
      phone: 'private',
    } as unknown as UserEntity);
    expect(Object.keys(dto).sort()).toEqual([
      'avatar',
      'email',
      'id',
      'name',
      'status',
    ]);
    expect(dto).toMatchObject({
      id: user.id,
      name: 'Reader',
      email: user.identity.email,
      status: { key: 'active', label: 'Active' },
    });
    expect(Object.keys(dto.avatar!).sort()).toEqual(['id', 'url']);
    expect(dto.avatar!.url).toContain('avatars/display.png');
    expect(Object.isFrozen(dto)).toBe(true);
    expect(Object.isFrozen(dto.status)).toBe(true);
    expect(Object.isFrozen(dto.avatar)).toBe(true);
    expect(JSON.stringify(dto)).not.toMatch(
      /password|roles|tokens|phone|storage_key/,
    );
  });

  it('retains the internal tombstone email and uses status, not name, to hide the avatar', () => {
    const deleted = new AuditUserDto({
      ...user,
      profile: {
        ...user.profile,
        name: { ...user.profile.name, preferred: null },
      },
      status: { key: 'deleted', label: 'Deleted' },
      identity: {
        email: 'deleted-3c7e863c-2a36-4ff3-9e2d-d73fdcb7a003@users.invalid',
      },
    } as UserEntity);
    expect(deleted).toEqual({
      id: user.id,
      name: 'Pat Person',
      email: 'deleted-3c7e863c-2a36-4ff3-9e2d-d73fdcb7a003@users.invalid',
      avatar: null,
      status: { key: 'deleted', label: 'Deleted' },
    });
    expect(JSON.stringify(deleted)).not.toContain(user.identity.email);
    const active = new AuditUserDto({
      ...user,
      profile: {
        name: { ...user.profile.name, preferred: 'Deleted User' },
        media: { avatar: null },
      },
    } as UserEntity);
    expect(active.email).toBe(user.identity.email);
    expect(active.status.key).toBe('active');
    expect(active.avatar).toBeNull();
  });
});
