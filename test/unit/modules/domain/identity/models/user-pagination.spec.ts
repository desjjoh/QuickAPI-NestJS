import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UserPaginationOptions } from '@/modules/domain/identity/models/user.model';

describe('UserPaginationOptions filters', () => {
  it('keeps filters optional', async () => {
    const query = plainToInstance(UserPaginationOptions, {});
    expect(await validate(query)).toEqual([]);
    expect(query.mfaEnabled).toBeUndefined();
  });

  it('normalizes single and repeated keys, false and explicit offsets', async () => {
    const query = plainToInstance(UserPaginationOptions, {
      status: ['disabled', 'active'],
      role: 'system-administrator',
      mfaEnabled: 'false',
      lastSignInFrom: '2026-11-01T01:30:00-04:00',
    });
    expect(await validate(query)).toEqual([]);
    expect(query).toMatchObject({
      status: ['disabled', 'active'],
      role: ['system-administrator'],
      mfaEnabled: false,
      lastSignInFrom: new Date('2026-11-01T05:30:00Z'),
    });
  });

  it.each([
    { status: ['active', 'deleted'] },
    { status: 'unknown' },
    { role: ['user', ' '] },
    { role: 'r'.repeat(65) },
    { mfaEnabled: 'yes' },
    { mfaEnabled: ['false', 'true'] },
    { createdFrom: '2026-02-29T00:00:00Z' },
    { createdTo: '2026-01-01T00:00:00' },
    { lastSignInFrom: '2026-01-01' },
    { lastSignInTo: 'invalid' },
  ])('rejects invalid filters %j', async (filters) => {
    const query = plainToInstance(UserPaginationOptions, filters);
    expect(await validate(query)).toEqual([
      expect.objectContaining({ property: Object.keys(filters)[0] }),
    ]);
  });
});
