import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditDailyTotals1796083200000 implements MigrationInterface {
  public readonly name = 'AuditDailyTotals1796083200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE \`audit_daily_totals\` (
                \`id\` varchar(16) NOT NULL,
                \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
                \`occurred_on\` date NOT NULL,
                \`event_count\` int UNSIGNED NOT NULL,
                UNIQUE INDEX \`IDX_audit_daily_totals_occurred_on\` (\`occurred_on\`),
                PRIMARY KEY (\`id\`)
            ) ENGINE = InnoDB
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE `audit_daily_totals`');
  }
}
