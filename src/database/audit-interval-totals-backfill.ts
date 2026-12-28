import { Between, In, type DataSource, type EntityManager } from 'typeorm';
import { auditIntervalMinutes } from '@/modules/domain/audit/helpers/audit-interval';
import { AuditIntervalTotalEntity } from '@/modules/domain/audit/entities/audit-interval-total.entity';

export class AuditIntervalTotalsBackfillError extends Error {}

const dayMilliseconds = 86_400_000;

function utcDay(value: string): number {
  const time = Date.parse(value + 'T00:00:00Z');

  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== value
  ) {
    throw new AuditIntervalTotalsBackfillError(
      'Use UTC dates in YYYY-MM-DD format.',
    );
  }

  return time;
}

// Writers must be paused and the source history complete for the requested days.
export async function backfillAuditIntervalTotals(
  dataSource: DataSource,
  from: string,
  until: string,
): Promise<{ intervals: number; events: number }> {
  const start = utcDay(from);
  const end = utcDay(until);

  if (start >= end) {
    throw new AuditIntervalTotalsBackfillError(
      '--until must be later than --from.',
    );
  }

  let intervals = 0;
  let events = 0;

  for (let day = start; day < end; day += dayMilliseconds) {
    const result = await dataSource.transaction((manager) =>
      reconcileDay(manager, day),
    );

    intervals += result.intervals;
    events += result.events;
  }

  return { intervals, events };
}

async function reconcileDay(manager: EntityManager, day: number) {
  const start = new Date(day);
  const end = new Date(day + dayMilliseconds);
  const counts = await manager.query<
    { slot: number | string; event_count: number | string }[]
  >(
    `SELECT TIMESTAMPDIFF(MINUTE, ?, occurred_at) DIV ? AS slot,
            COUNT(*) AS event_count
       FROM activity_audits
      WHERE occurred_at >= ? AND occurred_at < ?
      GROUP BY slot`,
    [start, auditIntervalMinutes, start, end],
  );

  const expected = new Map<number, number>();
  let events = 0;

  for (const row of counts) {
    const count = Number(row.event_count);
    const time = day + Number(row.slot) * auditIntervalMinutes * 60_000;

    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > 4_294_967_295 ||
      !Number.isInteger(time) ||
      time < day ||
      time >= end.getTime()
    ) {
      throw new AuditIntervalTotalsBackfillError(
        'Invalid audit interval or event count.',
      );
    }

    expected.set(time, count);
    events += count;
  }

  const totals = manager.getRepository(AuditIntervalTotalEntity);
  const where = { interval_start: Between(start, new Date(end.getTime() - 1)) };
  const existing = new Map(
    (await totals.findBy(where)).map((row) => [
      row.interval_start.getTime(),
      row,
    ]),
  );
  const missing: AuditIntervalTotalEntity[] = [];
  const changed: AuditIntervalTotalEntity[] = [];

  for (const [time, event_count] of expected) {
    const row = existing.get(time);

    if (!row) {
      missing.push(
        totals.create({ interval_start: new Date(time), event_count }),
      );
    } else if (row.event_count !== event_count) {
      changed.push(totals.merge(row, { event_count }));
    }

    existing.delete(time);
  }

  if (missing.length) await totals.insert(missing);
  if (changed.length) await totals.save(changed);
  if (existing.size)
    await totals.delete({
      id: In([...existing.values()].map((row) => row.id)),
    });

  const actual = await totals.findBy(where);

  if (
    actual.length !== expected.size ||
    actual.some(
      (row) => expected.get(row.interval_start.getTime()) !== row.event_count,
    )
  ) {
    throw new AuditIntervalTotalsBackfillError(
      `Stored totals do not match audit history for ${start.toISOString().slice(0, 10)}.`,
    );
  }

  return { intervals: expected.size, events };
}
