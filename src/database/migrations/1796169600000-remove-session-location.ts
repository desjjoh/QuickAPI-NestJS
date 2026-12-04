import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveSessionLocation1796169600000 implements MigrationInterface {
  public readonly name = 'RemoveSessionLocation1796169600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE \`user_sessions\`
        DROP COLUMN \`country_code\`,
        DROP COLUMN \`country_name\`,
        DROP COLUMN \`region_code\`,
        DROP COLUMN \`region_name\`,
        DROP COLUMN \`city\`,
        DROP COLUMN \`source\`,
        DROP COLUMN \`resolved_at\`
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE \`user_sessions\`
        ADD COLUMN \`country_code\` varchar(2) NULL,
        ADD COLUMN \`country_name\` varchar(255) NULL,
        ADD COLUMN \`region_code\` varchar(16) NULL,
        ADD COLUMN \`region_name\` varchar(255) NULL,
        ADD COLUMN \`city\` varchar(255) NULL,
        ADD COLUMN \`source\` varchar(16) NULL,
        ADD COLUMN \`resolved_at\` datetime NULL
    `);
  }
}
