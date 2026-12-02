import { jest } from '@jest/globals';
import { QueryFailedError } from 'typeorm';
import { runInTransaction } from '@/common/helpers/transaction.helper';
import {
  AuditActorType,
  AuditEventDomain,
  AuditSource,
} from '@/config/audit-events.config';
import { AuditDailyTotalEntity } from '@/modules/domain/audit/entities/audit-daily-total.entity';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { IdempotencyService } from '@/modules/system/idempotency/services/idempotency.service';
import {
  setupTestSuite,
  teardownTestSuite,
  type TestSuite,
} from '../../helpers/test-app';

describe('audit daily totals', () => {
  let suite: TestSuite;
  let audit: AuditService;

  beforeAll(async () => {
    suite = await setupTestSuite();
    audit = suite.app.get(AuditService);
  });
  afterEach(async () => {
    await suite.resetDatabase();
  });
  afterAll(async () => {
    await teardownTestSuite(suite);
  });

  function record(occurredAt: string) {
    return audit.record({
      domain: AuditEventDomain.IDENTITY,
      event: 'identity.audit_totals.test',
      actorType: AuditActorType.SYSTEM,
      source: AuditSource.SERVICE,
      occurredAt: new Date(occurredAt),
      metadata: {},
    });
  }

  function dailyTotals() {
    return suite.dataSource.getRepository(AuditDailyTotalEntity);
  }

  function eventCount() {
    return suite.dataSource.getRepository(AuditEventEntity).count();
  }

  it('round-trips UTC timestamps and keeps SQL-generated creation time in UTC', async () => {
    const occurredAt = '2026-12-01T00:00:00.123Z';
    const event = await record(occurredAt);
    const saved = await suite.dataSource
      .getRepository(AuditEventEntity)
      .findOneByOrFail({ id: event!.id });
    const [raw] = await suite.dataSource.query<
      { occurrence: string; creation: string; utc_now: string }[]
    >(
      `SELECT CAST(occurred_at AS CHAR) AS occurrence,
              CAST(createdAt AS CHAR) AS creation,
              CAST(UTC_TIMESTAMP(6) AS CHAR) AS utc_now
         FROM activity_audits WHERE id = ?`,
      [saved.id],
    );

    expect(saved.occurred_at.toISOString()).toBe(occurredAt);
    expect(raw.occurrence).toBe('2026-12-01 00:00:00.123000');
    expect(saved.createdAt.toISOString()).toBe(
      new Date(raw.creation.replace(' ', 'T') + 'Z').toISOString(),
    );
    const age =
      Date.parse(raw.utc_now.replace(' ', 'T') + 'Z') -
      saved.createdAt.getTime();
    expect(age).toBeGreaterThanOrEqual(0);
    expect(age).toBeLessThan(30_000);
    expect(await dailyTotals().find()).toEqual([
      expect.objectContaining({ occurred_on: '2026-12-01', event_count: 1 }),
    ]);
  });

  it('counts concurrent writes and buckets backdated events by UTC occurrence day', async () => {
    await Promise.all(
      Array.from({ length: 12 }, () => record('2026-12-01T00:00:00.000Z')),
    );
    await record('2026-11-30T23:59:59.999Z');

    expect(await eventCount()).toBe(13);
    expect(await dailyTotals().find({ order: { occurred_on: 'ASC' } })).toEqual(
      [
        expect.objectContaining({ occurred_on: '2026-11-30', event_count: 1 }),
        expect.objectContaining({ occurred_on: '2026-12-01', event_count: 12 }),
      ],
    );
  });

  it('rolls back both new daily rows and increments in the caller transaction', async () => {
    await record('2026-12-01T00:00:00.000Z');

    await expect(
      runInTransaction(suite.dataSource.manager, async (manager) => {
        await record('2026-12-01T00:00:00.000Z');
        await record('2026-11-30T23:59:59.999Z');

        expect(await manager.count(AuditEventEntity)).toBe(3);
        expect(await manager.count(AuditDailyTotalEntity)).toBe(2);
        throw new Error('rollback audit writes');
      }),
    ).rejects.toThrow('rollback audit writes');

    expect(await eventCount()).toBe(1);
    expect(await dailyTotals().find()).toEqual([
      expect.objectContaining({ occurred_on: '2026-12-01', event_count: 1 }),
    ]);
  });

  it('rolls back a standalone audit insert if the daily increment fails', async () => {
    const day = '2026-12-01';
    const totals = dailyTotals();
    const fullCount = 4_294_967_295;

    await totals.insert(
      totals.create({ occurred_on: day, event_count: fullCount }),
    );

    await expect(record('2026-12-01T00:00:00.000Z')).rejects.toBeInstanceOf(
      QueryFailedError,
    );

    expect(await eventCount()).toBe(0);
    expect(await totals.find()).toEqual([
      expect.objectContaining({ occurred_on: day, event_count: fullCount }),
    ]);
  });

  it('counts a completed idempotent operation once when it is replayed', async () => {
    const service = suite.app.get(IdempotencyService);
    const scope = {
      callerScope: 'public',
      operation: 'audit-counter-test',
      route: 'POST /audit-counter-test',
    } as const;
    const work = jest.fn(async () => {
      await record('2026-12-01T00:00:00.000Z');
      return { status: 204, body: null };
    });

    await service.execute(scope, 'audit-counter-key', 'fingerprint', work);
    await service.execute(scope, 'audit-counter-key', 'fingerprint', work);

    expect(work).toHaveBeenCalledTimes(1);
    expect(await eventCount()).toBe(1);
    expect(await dailyTotals().find()).toEqual([
      expect.objectContaining({ occurred_on: '2026-12-01', event_count: 1 }),
    ]);
  });
});
