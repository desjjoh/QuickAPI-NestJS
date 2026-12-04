import { AdministrationMetricsService } from '@/modules/api/v1/administration/service/metrics.service';

describe('UserManagement summary periods', () => {
  it.each([
    [
      '2026-01-12T12:00:00.000Z',
      '2025-12-13T12:00:00.000Z',
      '2025-11-13T12:00:00.000Z',
    ],
    [
      '2026-03-31T12:00:00.000Z',
      '2026-03-01T12:00:00.000Z',
      '2026-01-30T12:00:00.000Z',
    ],
  ])(
    'uses adjacent rolling 30-day windows at %s',
    async (asOf, recentStart, priorStart) => {
      const users = { total: 10, netLast30Days: -2, netPrior30Days: 1 };
      const mfa = { enabledUsers: 4, eligibleUsers: 8 };
      const sessions = { active: 5, usersWithActiveSessions: 4 };
      const countForAdministration = jest
        .fn()
        .mockResolvedValue({ users, mfa });
      const countActiveSessions = jest.fn().mockResolvedValue(sessions);
      const countUserInitiated = jest
        .fn()
        .mockResolvedValueOnce(15)
        .mockResolvedValueOnce(10);
      const service = new AdministrationMetricsService(
        { countForAdministration } as never,
        { countActiveSessions } as never,
        { countUserInitiated } as never,
      );

      await expect(service.readUsers(new Date(asOf))).resolves.toEqual({
        users,
        sessions,
        activity: { last30Days: 15, prior30Days: 10 },
        mfa,
      });
      expect(countForAdministration).toHaveBeenCalledWith(
        new Date(priorStart),
        new Date(recentStart),
        new Date(asOf),
      );
      expect(countActiveSessions).toHaveBeenCalledWith(new Date(asOf));
      expect(countUserInitiated.mock.calls).toEqual([
        [new Date(recentStart), new Date(asOf)],
        [new Date(priorStart), new Date(recentStart)],
      ]);
    },
  );
});

describe('Audit log summary periods', () => {
  it.each([
    ['2026-12-02T02:48:00Z', '2025-12-02T02:48:00Z', 365],
    ['2024-02-29T02:48:00Z', '2023-02-28T02:48:00Z', 366],
    ['2025-02-28T02:48:00Z', '2024-02-28T02:48:00Z', 366],
  ])('uses an exact yearly window ending at %s', async (end, start, days) => {
    const asOf = new Date(end);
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
      new Date(asOf.getTime() - 720 * 60 * 60 * 1000),
      new Date(asOf.getTime() - 168 * 60 * 60 * 1000),
      asOf,
    );
    expect(asOf.getTime() - Date.parse(start)).toBe(days * 86_400_000);
  });
});
