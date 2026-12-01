import { generatePrimaryId } from '@/common/helpers/nanoid.helper';
import {
  AuditActorType,
  AuditEventDomain,
  AuditSource,
} from '@/config/audit-events.config';
import { backfillAuditDailyTotals } from '@/database/audit-daily-totals-backfill';
import { AuditDailyTotalEntity } from '@/modules/domain/audit/entities/audit-daily-total.entity';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import {
  setupTestSuite,
  teardownTestSuite,
  type TestSuite,
} from '../../helpers/test-app';

describe('audit daily totals backfill', () => {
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
    // Write the stored wall time directly, as historical writers did before live counting.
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
    return suite.dataSource.getRepository(AuditDailyTotalEntity);
  }

  function orderedTotals() {
    return totals().find({ order: { occurred_on: 'ASC' } });
  }

  it('reconciles historical counts without modifying events and can run repeatedly', async () => {
    const historicalIds = [];
    for (const occurredAt of [
      '2025-11-30 23:59:59.999999',
      '2026-11-30 00:00:00.000000',
      '2026-11-30 23:59:59.999999',
      '2026-12-01 00:00:00.000000',
    ]) {
      historicalIds.push(await insertHistoricalEvent(occurredAt));
    }
    const incorrect = totals().create({
      occurred_on: '2026-11-30',
      event_count: 9,
    });
    const stale = totals().create({
      occurred_on: '2026-11-29',
      event_count: 2,
    });
    await totals().insert([incorrect, stale]);
    const persisted = await totals().findOneByOrFail({
      occurred_on: '2026-11-30',
    });
    const events = suite.dataSource.getRepository(AuditEventEntity);
    const originalEvents = await events.find({ order: { id: 'ASC' } });

    const result = await backfillAuditDailyTotals(suite.dataSource, 'UTC');

    expect(result).toEqual({ days: 3, events: 4 });
    const reconciled = await orderedTotals();
    expect(reconciled).toEqual([
      expect.objectContaining({ occurred_on: '2025-11-30', event_count: 1 }),
      expect.objectContaining({
        id: persisted.id,
        occurred_on: '2026-11-30',
        event_count: 2,
      }),
      expect.objectContaining({ occurred_on: '2026-12-01', event_count: 1 }),
    ]);
    expect(await backfillAuditDailyTotals(suite.dataSource, 'UTC')).toEqual(
      result,
    );
    expect(await orderedTotals()).toEqual(reconciled);
    expect(new Set(originalEvents.map(({ id }) => id))).toEqual(
      new Set(historicalIds),
    );
    expect(await events.find({ order: { id: 'ASC' } })).toEqual(originalEvents);
  });

  it('converts historical local times to UTC using the offset for each date', async () => {
    for (const occurredAt of [
      '2026-07-01 19:59:59.999999',
      '2026-07-01 20:00:00.000000',
      '2026-11-30 18:59:59.999999',
      '2026-11-30 19:00:00.000000',
    ]) {
      await insertHistoricalEvent(occurredAt);
    }

    expect(
      await backfillAuditDailyTotals(suite.dataSource, 'America/Toronto'),
    ).toEqual({
      days: 4,
      events: 4,
    });
    expect(await orderedTotals()).toEqual(
      ['2026-07-01', '2026-07-02', '2026-11-30', '2026-12-01'].map(
        (occurred_on) =>
          expect.objectContaining({ occurred_on, event_count: 1 }),
      ),
    );
  });

  it('keeps existing totals when the source time zone cannot be resolved', async () => {
    await totals().insert(
      totals().create({ occurred_on: '2026-12-01', event_count: 8 }),
    );
    const original = await orderedTotals();

    await expect(
      backfillAuditDailyTotals(suite.dataSource, 'Invalid/Zone'),
    ).rejects.toThrow('MySQL could not resolve the source time zone.');

    expect(await orderedTotals()).toEqual(original);
  });
});
