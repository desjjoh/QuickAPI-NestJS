import { In, type DataSource } from 'typeorm';
import { AuditDailyTotalEntity } from '@/modules/domain/audit/entities/audit-daily-total.entity';

export class AuditDailyTotalsBackfillError extends Error {}

interface AuditDayCount {
  occurred_on: string | null;
  event_count: number | string;
}

export async function backfillAuditDailyTotals(
  dataSource: DataSource,
  sourceTimeZone: string,
): Promise<{ days: number; events: number }> {
  const timeZone = sourceTimeZone === 'UTC' ? '+00:00' : sourceTimeZone;

  return dataSource.transaction(async (manager) => {
    const [probe] = await manager.query<Array<{ converted: string | null }>>(
      "SELECT CAST(CONVERT_TZ(UTC_TIMESTAMP(), ?, '+00:00') AS CHAR) AS converted",
      [timeZone],
    );

    if (!probe?.converted) {
      throw new AuditDailyTotalsBackfillError(
        'MySQL could not resolve the source time zone. Check the value and MySQL time-zone tables.',
      );
    }

    const counts = await manager.query<AuditDayCount[]>(
      `SELECT CAST(DATE(CONVERT_TZ(occurred_at, ?, '+00:00')) AS CHAR) AS occurred_on,
              COUNT(*) AS event_count
         FROM activity_audits
        GROUP BY occurred_on`,
      [timeZone],
    );
    const expected = new Map<string, number>();
    let events = 0;

    for (const { occurred_on: day, event_count: count } of counts) {
      const eventCount = Number(count);

      if (
        !day ||
        !Number.isInteger(eventCount) ||
        eventCount < 1 ||
        eventCount > 4_294_967_295
      ) {
        throw new AuditDailyTotalsBackfillError(
          'An audit day could not be converted or its count exceeds the counter range.',
        );
      }

      expected.set(day, eventCount);
      events += eventCount;
    }

    const totals = manager.getRepository(AuditDailyTotalEntity);
    const existing = new Map(
      (await totals.find()).map((row) => [row.occurred_on, row]),
    );
    const missing: AuditDailyTotalEntity[] = [];
    const changed: AuditDailyTotalEntity[] = [];

    for (const [day, event_count] of expected) {
      const row = existing.get(day);

      if (!row) {
        missing.push(totals.create({ occurred_on: day, event_count }));
      } else if (row.event_count !== event_count) {
        changed.push(totals.merge(row, { event_count }));
      }

      existing.delete(day);
    }

    // Any remaining totals have no corresponding audit events.
    if (missing.length) await totals.insert(missing);
    if (changed.length) await totals.save(changed);
    if (existing.size)
      await totals.delete({ occurred_on: In([...existing.keys()]) });

    const actual = await totals.find();

    if (
      actual.length !== expected.size ||
      actual.some((row) => expected.get(row.occurred_on) !== row.event_count)
    ) {
      throw new AuditDailyTotalsBackfillError(
        'The stored totals do not match the audit history.',
      );
    }

    return { days: expected.size, events };
  });
}
