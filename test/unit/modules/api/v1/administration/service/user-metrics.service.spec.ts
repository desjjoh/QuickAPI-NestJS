import { AdministrationMetricsService } from '@/modules/api/v1/administration/service/metrics.service';

describe('Account management summary', () => {
  it('returns 12 UTC months and uses the current account total for the final month', async () => {
    const metrics = {
      users: { total: 10 },
      historicalTotals: [0, 0, 1, 2, 2, 3, 4, 5, 7, 8, 9],
      mfa: { enabledUsers: 4, eligibleUsers: 8 },
    };
    const countForAdministration = jest.fn().mockResolvedValue(metrics);
    const service = new AdministrationMetricsService(
      { countForAdministration } as never,
      {} as never,
    );

    const result = await service.readUsers(new Date('2026-01-01T00:00:00Z'));

    expect(result.mfa).toEqual(metrics.mfa);
    expect(result.users.total).toBe(10);
    expect(result.users.population).toHaveLength(12);
    expect(result.users.population[0]).toEqual({ month: '2025-02', total: 0 });
    expect(result.users.population[1]).toEqual({ month: '2025-03', total: 0 });
    expect(result.users.population[10]).toEqual({ month: '2025-12', total: 9 });
    expect(result.users.population[11]).toEqual({
      month: '2026-01',
      total: 10,
    });
    expect(countForAdministration).toHaveBeenCalledTimes(1);
    expect(countForAdministration).toHaveBeenCalledWith(
      Array.from(
        { length: 11 },
        (_, index) => new Date(Date.UTC(2025, 2 + index, 1)),
      ),
    );
  });
});

describe('Audit log summary periods', () => {
  it.each([
    ['2026-12-02T02:48:00Z', '2025-12-02T02:45:00Z', '2026-12-02T02:45:00Z'],
    ['2024-02-29T02:48:00Z', '2023-02-28T02:45:00Z', '2024-02-29T02:45:00Z'],
    ['2025-02-28T02:48:00Z', '2024-02-28T02:45:00Z', '2025-02-28T02:45:00Z'],
    ['2026-01-01T00:00:00Z', '2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z'],
  ])(
    'includes the complete cutoff and current intervals at %s',
    async (end, start, current) => {
      const asOf = new Date(end);
      const interval = new Date(current);
      const timeZone = 'America/Toronto';
      const startDate = '2023-02-27';
      const endDate = '2024-02-28';
      const calendarTotals = jest.fn().mockResolvedValue({
        startDate,
        endDate,
        dailyTotals: [{ occurred_on: startDate, event_count: 9 }],
      });
      const totals = { lastYear: 7, last7Days: 2, last30Days: 4 };
      const rollingTotals = jest.fn().mockResolvedValue(totals);
      const service = new AdministrationMetricsService(
        {} as never,
        { calendarTotals, rollingTotals } as never,
      );

      await expect(service.readAudits(timeZone, asOf)).resolves.toEqual({
        startDate,
        endDate,
        counts: { [startDate]: 9 },
        totals,
      });
      expect(calendarTotals).toHaveBeenCalledWith(timeZone, asOf);
      expect(rollingTotals).toHaveBeenCalledWith(
        new Date(start),
        new Date(interval.getTime() - 720 * 60 * 60 * 1000),
        new Date(interval.getTime() - 168 * 60 * 60 * 1000),
        interval,
      );
    },
  );
});
