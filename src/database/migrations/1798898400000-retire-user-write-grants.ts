import { MigrationInterface, QueryRunner } from 'typeorm';

export class RetireUserWriteGrants1798898400000 implements MigrationInterface {
  name = 'RetireUserWriteGrants1798898400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const keys = ['create_users', 'update_users'];

    await queryRunner.query(
      `DELETE rp FROM role_permissions rp
       INNER JOIN roles r ON r.id = rp.role_id
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE r.\`key\` = 'administrator' AND p.\`key\` IN (?, ?)`,
      keys,
    );

    // Keep the permission record if any independent role still references it.
    await queryRunner.query(
      `DELETE p FROM permissions p
       LEFT JOIN role_permissions rp ON rp.permission_id = p.id
       WHERE p.\`key\` IN (?, ?) AND rp.permission_id IS NULL`,
      keys,
    );
  }

  public async down(): Promise<void> {
    // Previous grants cannot be inferred safely. Re-seed the prior release
    // explicitly if restoring its Administrator baseline is intended.
  }
}
