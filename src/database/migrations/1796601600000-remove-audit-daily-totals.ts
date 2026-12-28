import { MigrationInterface, QueryRunner } from 'typeorm';
import { AuditDailyTotals1796083200000 } from './1796083200000-audit-daily-totals';

export class RemoveAuditDailyTotals1796601600000 implements MigrationInterface {
  public readonly name = 'RemoveAuditDailyTotals1796601600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Interval writers may have counted more events since the cutover.
    const missing: { occurred_on: string }[] = await queryRunner.query(`
      SELECT d.occurred_on
      FROM audit_daily_totals d
      LEFT JOIN (
        SELECT DATE(interval_start) AS utc_day, SUM(event_count) AS total
        FROM audit_interval_totals
        GROUP BY DATE(interval_start)
      ) i ON i.utc_day = d.occurred_on
      WHERE COALESCE(i.total, 0) < d.event_count
      LIMIT 1
    `);

    if (missing.length)
      throw new Error(
        'Verify the audit interval backfill before removing audit_daily_totals.',
      );

    await queryRunner.query('DROP TABLE `audit_daily_totals`');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await new AuditDailyTotals1796083200000().up(queryRunner);
    await queryRunner.query(`
      INSERT INTO audit_daily_totals (id, occurred_on, event_count)
      SELECT MIN(id), DATE(interval_start), SUM(event_count)
      FROM audit_interval_totals
      GROUP BY DATE(interval_start)
    `);
  }
}
