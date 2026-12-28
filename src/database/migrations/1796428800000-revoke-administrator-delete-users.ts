import { MigrationInterface, QueryRunner } from 'typeorm';

export class RevokeAdministratorDeleteUsers1796428800000
  implements MigrationInterface
{
  public readonly name = 'RevokeAdministratorDeleteUsers1796428800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE rp FROM role_permissions rp
      INNER JOIN roles r ON r.id = rp.role_id
      INNER JOIN permissions p ON p.id = rp.permission_id
      WHERE r.\`key\` = 'administrator' AND p.\`key\` = 'delete_users'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT IGNORE INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
      WHERE r.\`key\` = 'administrator' AND p.\`key\` = 'delete_users'
    `);
  }
}
