import { jest } from '@jest/globals';
import { QueryFailedError } from 'typeorm';
import { runInTransaction } from '@/common/helpers/transaction.helper';
import { logger } from '@/config/logger.config';
import {
  AuditActorType,
  AuditEventDomain,
  AuditSource,
} from '@/config/audit-events.config';
import { AuditIntervalTotalEntity } from '@/modules/domain/audit/entities/audit-interval-total.entity';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import { AdministrationMetricsService } from '@/modules/api/v1/administration/service/metrics.service';
import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { IdempotencyService } from '@/modules/system/idempotency/services/idempotency.service';
import {
  setupTestSuite,
  teardownTestSuite,
  type TestSuite,
} from '../../helpers/test-app';

describe('audit interval totals', () => {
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

  function intervalTotals() {
    return suite.dataSource.getRepository(AuditIntervalTotalEntity);
  }

  function eventCount() {
    return suite.dataSource.getRepository(AuditEventEntity).count();
  }

  it.each([
    ['Asia/Kathmandu', '2026-03-08T18:15:00Z'],
    ['Asia/Kolkata', '2026-03-08T18:30:00Z'],
    ['America/Toronto', '2026-03-09T04:00:00Z'],
    ['UTC', '2026-03-09T00:00:00Z'],
    ['Invalid/Retained', '2026-03-09T00:00:00Z'],
  ])(
    'splits adjacent intervals at midnight in %s without raw events',
    async (zone, midnight) => {
      const start = new Date(midnight);
      const totals = intervalTotals();
      await totals.insert(
        totals.create([
          {
            interval_start: new Date(start.getTime() - 900_000),
            event_count: 3,
          },
          { interval_start: start, event_count: 5 },
        ]),
      );
      expect(await eventCount()).toBe(0);
      const metrics = suite.app.get(AdministrationMetricsService);
      const warn = jest
        .spyOn(logger, 'warn')
        .mockImplementation(() => undefined);
      try {
        expect(await metrics.readAudits(zone, start)).toEqual({
          startDate: '2025-03-09',
          endDate: '2026-03-09',
          counts: { '2026-03-08': 3, '2026-03-09': 5 },
          totals: { last7Days: 8, last30Days: 8, lastYear: 8 },
        });
        if (zone === 'Invalid/Retained') {
          expect(warn).toHaveBeenCalledWith(
            { timeZone: zone },
            expect.stringContaining('UTC'),
          );
        } else {
          expect(warn).not.toHaveBeenCalled();
        }
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('includes the cutoff and live intervals but excludes the following interval from rolling totals', async () => {
    const totals = intervalTotals();
    const starts = [
      '2025-12-01T14:15:00Z',
      '2025-12-01T14:30:00Z',
      '2026-11-01T14:15:00Z',
      '2026-11-01T14:30:00Z',
      '2026-11-24T14:15:00Z',
      '2026-11-24T14:30:00Z',
      '2026-12-01T14:30:00Z',
      '2026-12-01T14:45:00Z',
    ];
    await totals.insert(
      totals.create(
        starts.map((time) => ({
          interval_start: new Date(time),
          event_count: 2,
        })),
      ),
    );
    const metrics = suite.app.get(AdministrationMetricsService);
    const result = await metrics.readAudits(
      'UTC',
      new Date('2026-12-01T14:37:00Z'),
    );
    expect(result.totals).toEqual({
      lastYear: 12,
      last30Days: 8,
      last7Days: 4,
    });
    expect(result.counts['2026-12-01']).toBe(4);
  });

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
    expect(await intervalTotals().find()).toEqual([
      expect.objectContaining({
        interval_start: new Date('2026-12-01T00:00:00Z'),
        event_count: 1,
      }),
    ]);
  });

  it('counts concurrent writes and buckets backdated events by UTC occurrence interval', async () => {
    await Promise.all(
      Array.from({ length: 12 }, () => record('2026-12-01T00:00:00.000Z')),
    );
    await record('2026-11-30T23:59:59.999Z');

    expect(await eventCount()).toBe(13);
    expect(
      await intervalTotals().find({ order: { interval_start: 'ASC' } }),
    ).toEqual([
      expect.objectContaining({
        interval_start: new Date('2026-11-30T23:45:00Z'),
        event_count: 1,
      }),
      expect.objectContaining({
        interval_start: new Date('2026-12-01T00:00:00Z'),
        event_count: 12,
      }),
    ]);
  });

  it('rolls back both new interval rows and increments in the caller transaction', async () => {
    await record('2026-12-01T00:00:00.000Z');

    await expect(
      runInTransaction(suite.dataSource.manager, async (manager) => {
        await record('2026-12-01T00:00:00.000Z');
        await record('2026-11-30T23:59:59.999Z');

        expect(await manager.count(AuditEventEntity)).toBe(3);
        expect(await manager.count(AuditIntervalTotalEntity)).toBe(2);
        throw new Error('rollback audit writes');
      }),
    ).rejects.toThrow('rollback audit writes');

    expect(await eventCount()).toBe(1);
    expect(await intervalTotals().find()).toEqual([
      expect.objectContaining({
        interval_start: new Date('2026-12-01T00:00:00Z'),
        event_count: 1,
      }),
    ]);
  });

  it('rolls back a standalone audit insert if the interval increment fails', async () => {
    const start = new Date('2026-12-01T00:00:00Z');
    const totals = intervalTotals();
    const fullCount = 4_294_967_295;

    await totals.insert(
      totals.create({ interval_start: start, event_count: fullCount }),
    );

    await expect(record('2026-12-01T00:00:00.000Z')).rejects.toBeInstanceOf(
      QueryFailedError,
    );

    expect(await eventCount()).toBe(0);
    expect(await totals.find()).toEqual([
      expect.objectContaining({
        interval_start: start,
        event_count: fullCount,
      }),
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
    expect(await intervalTotals().find()).toEqual([
      expect.objectContaining({
        interval_start: new Date('2026-12-01T00:00:00Z'),
        event_count: 1,
      }),
    ]);
  });
});
