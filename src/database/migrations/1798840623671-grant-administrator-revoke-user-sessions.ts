import { MigrationInterface, QueryRunner } from 'typeorm';

export class GrantAdministratorRevokeUserSessions1798840623671
  implements MigrationInterface
{
  name = 'GrantAdministratorRevokeUserSessions1798840623671';

  // A stable ID lets rollback distinguish this row from a pre-existing permission.
  private readonly permissionId = 'UNcTKP7VVjmRpoXE';
  private readonly permissionKey = 'revoke_user_sessions';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `INSERT INTO permissions (id, \`key\`, label, description)
       SELECT ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE \`key\` = ?)`,
      [
        this.permissionId,
        this.permissionKey,
        'Revoke user sessions',
        'Allows revoking all active sessions for a user account.',
        this.permissionKey,
      ],
    );

    await queryRunner.query(
      `INSERT INTO role_permissions (role_id, permission_id)
       SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
       WHERE r.\`key\` = 'administrator' AND p.\`key\` = ?
         AND NOT EXISTS (
           SELECT 1 FROM role_permissions rp
           WHERE rp.role_id = r.id AND rp.permission_id = p.id
         )`,
      [this.permissionKey],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE rp FROM role_permissions rp
       INNER JOIN roles r ON r.id = rp.role_id
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE r.\`key\` = 'administrator' AND p.\`key\` = ?`,
      [this.permissionKey],
    );
    await queryRunner.query(
      `DELETE FROM permissions WHERE id = ? AND \`key\` = ?
       AND NOT EXISTS (SELECT 1 FROM role_permissions WHERE permission_id = ?)`,
      [this.permissionId, this.permissionKey, this.permissionId],
    );
  }
}
