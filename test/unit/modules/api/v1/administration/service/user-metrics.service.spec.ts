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
  it('includes the leap-day anniversary in the chart and preserves summary windows', async () => {
    const dailyTotals = jest.fn().mockResolvedValue([
      { occurred_on: '2023-02-28', event_count: 9 },
      { occurred_on: '2023-03-01', event_count: 1 },
      { occurred_on: '2024-01-31', event_count: 2 },
      { occurred_on: '2024-02-23', event_count: 3 },
      { occurred_on: '2024-02-29', event_count: 4 },
    ]);
    const service = new AdministrationMetricsService(
      {} as never,
      {} as never,
      { dailyTotals } as never,
    );

    await expect(
      service.readAudits(new Date('2024-02-29T23:59:59Z')),
    ).resolves.toEqual({
      startDate: '2023-02-28',
      endDate: '2024-02-29',
      counts: {
        '2023-02-28': 9,
        '2023-03-01': 1,
        '2024-01-31': 2,
        '2024-02-23': 3,
        '2024-02-29': 4,
      },
      totals: { lastYear: 10, last7Days: 7, last30Days: 9 },
    });
    expect(dailyTotals).toHaveBeenCalledWith('2023-02-28', '2024-02-29');
  });
});
