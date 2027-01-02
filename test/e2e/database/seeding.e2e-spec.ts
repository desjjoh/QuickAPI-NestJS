import { jest } from '@jest/globals';
import type { Seeder } from '@/modules/system/seeder/types/seeder.types';
import { DataSource } from 'typeorm';
import { seedDatabase } from '@/database/seeders';
import { logger } from '@/config/logger.config';
import { TimezoneEntity } from '@/modules/domain/library/entities/time-zone.entity';
import { CountryEntity } from '@/modules/domain/library/entities/country.entity';
import {
  ROLE_KEYS,
  RoleSeeder,
} from '@/modules/domain/identity/seeders/role.seeder';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';
import { PermissionEntity } from '@/modules/domain/identity/entities/permission.entity';
import {
  initializeTestDataSource,
  closeTestDataSource,
  withRollbackTransaction,
} from '../../helpers/database/test-database';

describe('explicit database seeding', () => {
  let source: DataSource;

  beforeAll(async () => {
    source = await initializeTestDataSource();
  });
  afterAll(async () => {
    await closeTestDataSource(source);
  });

  it('repeats the baseline without duplicating records or role permissions', async () => {
    const snapshot = async () => ({
      countries: await source.getRepository(CountryEntity).count(),
      roles: await source
        .getRepository(RoleEntity)
        .find({ order: { key: 'ASC' } }),
      permissions: await source.getRepository(PermissionEntity).count(),
    });
    const before = await snapshot();
    expect(before.countries).toBeGreaterThan(0);
    expect(before.roles.length).toBeGreaterThan(0);

    await seedDatabase(source);
    await seedDatabase(source);

    expect(await snapshot()).toEqual(before);
  });

  it('restores minimum protection without removing manually enabled protection', async () => {
    await withRollbackTransaction(source, async ({ manager }) => {
      const roles = manager.getRepository(RoleEntity);
      await roles.update(
        { key: ROLE_KEYS.ADMINISTRATOR },
        { protected: false },
      );
      await roles.update(
        { key: ROLE_KEYS.SYSTEM_ADMINISTRATOR },
        { protected: false },
      );
      await roles.update({ key: ROLE_KEYS.USER }, { protected: true });

      const seeder = new RoleSeeder();
      await seeder.run(manager);
      await seeder.run(manager);

      for (const key of Object.values(ROLE_KEYS)) {
        expect((await roles.findOneByOrFail({ key })).protected).toBe(true);
      }
    });
  });

  it('warns about unsupported retained time zones without blocking seeding', async () => {
    const zones = source.getRepository(TimezoneEntity);
    const key = 'Invalid/Retained';
    await zones.insert(
      zones.create({
        key,
        label: key,
        long_name: key,
        region: 'Invalid',
        exemplar_city: 'Retained',
      }),
    );
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      await seedDatabase(source);
      expect(warn).toHaveBeenCalledWith(
        { unsupportedTimeZones: [key] },
        expect.stringContaining('UTC'),
      );
      expect(await zones.existsBy({ key })).toBe(true);
    } finally {
      warn.mockRestore();
      await zones.delete({ key });
    }
  });

  it('rolls back earlier groups when a later group fails', async () => {
    const later = jest.fn<Seeder['run']>();
    const before = await source.getRepository(CountryEntity).count();
    await expect(
      seedDatabase(source, [
        {
          name: 'Write',
          seeders: [
            {
              name: 'write',
              order: 1,
              run: async (manager) => {
                await manager
                  .getRepository(CountryEntity)
                  .update({ key: 'canada' }, { label: 'Must roll back' });
                return { created: 0, skipped: 1 };
              },
            },
          ],
        },
        {
          name: 'Fail',
          seeders: [
            {
              name: 'fail',
              order: 1,
              run: async () => {
                throw new Error('injected seed failure');
              },
            },
          ],
        },
        {
          name: 'Never',
          seeders: [{ name: 'never', order: 1, run: later }],
        },
      ]),
    ).rejects.toThrow('injected seed failure');

    expect(
      (
        await source
          .getRepository(CountryEntity)
          .findOneByOrFail({ key: 'canada' })
      ).label,
    ).toBe('Canada');
    expect(await source.getRepository(CountryEntity).count()).toBe(before);
    expect(later).not.toHaveBeenCalled();
  });
});
