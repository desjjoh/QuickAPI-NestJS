import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRoleProtection1798737460954 implements MigrationInterface {
  name = 'AddRoleProtection1798737460954';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE `roles` ADD COLUMN `protected` tinyint NOT NULL DEFAULT 0',
    );
    await queryRunner.query(
      'UPDATE `roles` SET `protected` = 1 WHERE `key` IN (?, ?)',
      ['administrator', 'system-administrator'],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE `roles` DROP COLUMN `protected`');
  }
}
