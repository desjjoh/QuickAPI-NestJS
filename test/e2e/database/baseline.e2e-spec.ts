import { UserAdministrationPermissions } from '@/config/permissions.config';
import { AddRoleProtection1798737460954 } from '@/database/migrations/1798737460954-add-role-protection';
import { GrantAdministratorRevokeUserSessions1798840623671 } from '@/database/migrations/1798840623671-grant-administrator-revoke-user-sessions';
import { RetireUserWriteGrants1798898400000 } from '@/database/migrations/1798898400000-retire-user-write-grants';
import { SEEDER_GROUPS } from '@/database/seeders';
import { SeederService } from '@/modules/system/seeder/services/seeder.services';
import { DataSource } from 'typeorm';
import { PermissionEntity } from '@/modules/domain/identity/entities/permission.entity';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';
import {
  PermissionSeeder,
  PERMISSIONS_SEED,
} from '@/modules/domain/identity/seeders/permission.seeder';
import {
  RoleSeeder,
  ROLES_SEED,
} from '@/modules/domain/identity/seeders/role.seeder';
import {
  closeTestDataSource,
  initializeTestDataSource,
  resetMutableTables,
  withRollbackTransaction,
} from '../../helpers/database/test-database';

describe('fresh database baseline', () => {
  let source: DataSource;

  beforeAll(async () => {
    source = await initializeTestDataSource();
    await resetMutableTables(source);
  });

  afterAll(async () => {
    await closeTestDataSource(source);
  });

  it('creates exactly the current entity tables and matches their schema', async () => {
    const tables: Array<{ name: string }> = await source.query(
      'SELECT TABLE_NAME AS name FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()',
    );
    const expected = [
      ...source.entityMetadatas.map((metadata) => metadata.tableName),
      'typeorm_migrations',
    ];

    expect(tables.map((table) => table.name).sort()).toEqual(expected.sort());

    const columns = await source.query(
      "SELECT DATA_TYPE AS dataType, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'roles' AND COLUMN_NAME = 'protected'",
    );
    expect(columns).toEqual([
      { dataType: 'tinyint', nullable: 'NO', defaultValue: '0' },
    ]);

    const schema = await source.driver.createSchemaBuilder().log();

    expect(schema.upQueries.map((query) => query.query)).toEqual([]);
  });

  it('protects existing administrator roles and rolls back without removing roles', async () => {
    const runner = source.createQueryRunner();
    const migration = new AddRoleProtection1798737460954();
    await runner.connect();
    try {
      // MySQL DDL can implicitly commit. Shadow roles only on this connection.
      await runner.query(
        'CREATE TEMPORARY TABLE `roles` (`key` varchar(64) PRIMARY KEY)',
      );
      try {
        const keys = [
          'administrator',
          'custom',
          'system-administrator',
          'user',
        ];
        for (const key of keys) {
          await runner.query('INSERT INTO `roles` (`key`) VALUES (?)', [key]);
        }

        await migration.up(runner);
        expect(
          await runner.query(
            'SELECT `key`, `protected` FROM `roles` ORDER BY `key`',
          ),
        ).toEqual([
          { key: 'administrator', protected: 1 },
          { key: 'custom', protected: 0 },
          { key: 'system-administrator', protected: 1 },
          { key: 'user', protected: 0 },
        ]);

        await migration.down(runner);
        expect(
          await runner.query('SELECT * FROM `roles` ORDER BY `key`'),
        ).toEqual(keys.map((key) => ({ key })));
      } finally {
        await runner.query('DROP TEMPORARY TABLE `roles`');
      }
    } finally {
      await runner.release();
    }
  });

  it('grants session revocation on upgrade and reverses only the new grant and permission', async () => {
    await withRollbackTransaction(source, async (runner) => {
      const migration = new GrantAdministratorRevokeUserSessions1798840623671();
      const key = UserAdministrationPermissions.REVOKE_USER_SESSIONS;
      const permissions = runner.manager.getRepository(PermissionEntity);
      const grants = () =>
        runner.query(
          'SELECT role_id, permission_id FROM role_permissions ORDER BY role_id, permission_id',
        );

      await migration.down(runner);
      expect(await permissions.countBy({ key })).toBe(0);
      const before = await grants();
      await migration.up(runner);
      await migration.up(runner);

      const permission = await permissions.findOneByOrFail({ key });
      expect(permission).toMatchObject(
        PERMISSIONS_SEED.find((seed) => seed.key === key)!,
      );
      const administrator = await runner.manager
        .getRepository(RoleEntity)
        .findOneByOrFail({ key: 'administrator' });
      const after = await grants();
      expect(after).toHaveLength(before.length + 1);
      expect(after).toContainEqual({
        role_id: administrator.id,
        permission_id: permission.id,
      });

      await migration.down(runner);
      expect(await grants()).toEqual(before);
      expect(await permissions.countBy({ key })).toBe(0);
    });
  });

  it('preserves independent grants when rolling back session revocation', async () => {
    await withRollbackTransaction(source, async (runner) => {
      const migration = new GrantAdministratorRevokeUserSessions1798840623671();
      const key = UserAdministrationPermissions.REVOKE_USER_SESSIONS;
      const roles = runner.manager.getRepository(RoleEntity);
      const custom = await roles.save(
        roles.create({
          key: 'custom-session-manager',
          label: 'Custom',
          protected: false,
        }),
      );
      const permission = await runner.manager
        .getRepository(PermissionEntity)
        .findOneByOrFail({ key });
      await runner.query(
        'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)',
        [custom.id, permission.id],
      );

      await migration.down(runner);
      const retained = await roles.findOneByOrFail({ id: custom.id });
      expect(retained.permissions?.map(({ key }) => key)).toEqual([key]);
    });
  });

  it('retires only Administrator write grants and preserves custom assignments across reseeding', async () => {
    await withRollbackTransaction(source, async (runner) => {
      const migration = new RetireUserWriteGrants1798898400000();
      const { manager } = runner;
      const roles = manager.getRepository(RoleEntity);
      const permissions = manager.getRepository(PermissionEntity);
      const admin = await roles.findOneByOrFail({ key: 'administrator' });
      const custom = await roles.save(
        roles.create({
          key: 'custom-user-writer',
          label: 'Custom',
          protected: false,
        }),
      );
      const [create, update] = await permissions.save(
        ['create_users', 'update_users'].map((key) =>
          permissions.create({ key, label: key }),
        ),
      );

      await runner.query(
        'INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?), (?, ?), (?, ?)',
        [admin.id, create.id, admin.id, update.id, custom.id, update.id],
      );

      await migration.up(runner);
      await migration.up(runner);
      await new PermissionSeeder().run(manager);
      await new RoleSeeder().run(manager);

      const grants = async (id: string) =>
        (await roles.findOneByOrFail({ id })).permissions
          ?.map((p) => p.key)
          .sort();
      expect(await grants(admin.id)).toEqual(
        admin.permissions?.map((p) => p.key).sort(),
      );
      expect(await grants(custom.id)).toEqual(['update_users']);
      expect(await permissions.countBy({ key: 'create_users' })).toBe(0);

      await migration.down();
      expect(await grants(admin.id)).toEqual(
        admin.permissions?.map((p) => p.key).sort(),
      );
    });
  });

  it('seeds only the current authorization catalog', async () => {
    // Other suites add custom roles. Test the seed catalog from a clean,
    // transaction-local authorization state rather than relying on suite order.
    await withRollbackTransaction(source, async ({ manager }) => {
      for (const table of ['role_permissions', 'roles', 'permissions']) {
        await manager.query(`DELETE FROM \`${table}\``);
      }
      for (const group of SEEDER_GROUPS) {
        await new SeederService(manager, group.seeders, group.name).run();
      }
      const roles = await manager.getRepository(RoleEntity).find();
      const permissions = await manager.getRepository(PermissionEntity).find();

      expect(roles.map((role) => role.key).sort()).toEqual(
        ROLES_SEED.map((role) => role.key).sort(),
      );
      expect(permissions.map((permission) => permission.key).sort()).toEqual(
        PERMISSIONS_SEED.map((permission) => permission.key).sort(),
      );

      const managementKey =
        UserAdministrationPermissions.MANAGE_PROTECTED_ACCOUNTS;
      expect(
        permissions.filter(({ key }) => key === managementKey),
      ).toHaveLength(1);

      for (const seed of ROLES_SEED) {
        const role = roles.find((candidate) => candidate.key === seed.key)!;

        expect(role.protected).toBe(seed.protected);
        expect(role.permissions?.map(({ key }) => key)).not.toContain(
          managementKey,
        );
        expect(
          role.permissions?.map((permission) => permission.key).sort(),
        ).toEqual([...seed.permissions].sort());
      }
    });
  });
});
