import { generatePrimaryId } from '@/common/helpers/nanoid.helper';
import {
  AuditActorType,
  AuditEventDomain,
  AuditSource,
} from '@/config/audit-events.config';
import { backfillAuditIntervalTotals } from '@/database/audit-interval-totals-backfill';
import { AuditIntervalTotalEntity } from '@/modules/domain/audit/entities/audit-interval-total.entity';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import {
  setupTestSuite,
  teardownTestSuite,
  type TestSuite,
} from '../../helpers/test-app';

describe('audit interval totals backfill', () => {
  let suite: TestSuite;

  beforeAll(async () => {
    suite = await setupTestSuite();
  });
  afterEach(async () => {
    await suite.resetDatabase();
  });
  afterAll(async () => {
    await teardownTestSuite(suite);
  });

  async function insertHistoricalEvent(occurredAt: string) {
    const id = generatePrimaryId();
    // Write the UTC timestamp directly to bypass live counting.
    await suite.dataSource.query(
      `INSERT INTO activity_audits (id, domain, event, actor_type, source, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        AuditEventDomain.IDENTITY,
        'identity.audit_totals.backfill_test',
        AuditActorType.SYSTEM,
        AuditSource.SERVICE,
        occurredAt,
      ],
    );
    return id;
  }

  function totals() {
    return suite.dataSource.getRepository(AuditIntervalTotalEntity);
  }

  function orderedTotals() {
    return totals().find({ order: { interval_start: 'ASC' } });
  }

  it('reconciles a bounded UTC range repeatedly without touching archived totals or raw events', async () => {
    for (const instant of [
      '2026-11-29 23:59:59.999999',
      '2026-11-30 00:00:00.000000',
      '2026-11-30 00:14:59.999999',
      '2026-11-30 00:15:00.000000',
      '2026-11-30 23:59:59.999999',
      '2026-12-01 00:00:00.000000',
      '2026-12-02 00:00:00.000000',
    ])
      await insertHistoricalEvent(instant);

    const row = (instant: string, event_count: number) => ({
      interval_start: new Date(instant),
      event_count,
    });
    const archived = row('2026-11-29T23:45:00Z', 10);
    const incorrect = row('2026-11-30T00:00:00Z', 9);
    const stale = row('2026-11-30T00:30:00Z', 2);
    const later = row('2026-12-02T00:00:00Z', 12);
    await totals().insert(totals().create([archived, incorrect, stale, later]));
    const persisted = await totals().findOneByOrFail(incorrect);
    const events = suite.dataSource.getRepository(AuditEventEntity);
    const original = await events.find({ order: { id: 'ASC' } });
    const run = () =>
      backfillAuditIntervalTotals(suite.dataSource, '2026-11-30', '2026-12-02');

    expect(await run()).toEqual({ intervals: 4, events: 5 });
    const reconciled = await orderedTotals();
    expect(reconciled).toMatchObject([
      archived,
      { ...incorrect, id: persisted.id, event_count: 2 },
      row('2026-11-30T00:15:00Z', 1),
      row('2026-11-30T23:45:00Z', 1),
      row('2026-12-01T00:00:00Z', 1),
      later,
    ]);
    expect(await run()).toEqual({ intervals: 4, events: 5 });
    expect(await orderedTotals()).toEqual(reconciled);
    expect(await events.find({ order: { id: 'ASC' } })).toEqual(original);
  });
});
