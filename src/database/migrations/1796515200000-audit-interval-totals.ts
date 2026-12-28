import { MigrationInterface, QueryRunner } from 'typeorm';

export class AuditIntervalTotals1796515200000 implements MigrationInterface {
  public readonly name = 'AuditIntervalTotals1796515200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
            CREATE TABLE \`audit_interval_totals\` (
                \`id\` varchar(16) NOT NULL,
                \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
                \`interval_start\` datetime NOT NULL,
                \`event_count\` int UNSIGNED NOT NULL,
                UNIQUE INDEX \`IDX_audit_interval_totals_interval_start\` (\`interval_start\`),
                PRIMARY KEY (\`id\`)
            ) ENGINE = InnoDB
        `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE `audit_interval_totals`');
  }
}
