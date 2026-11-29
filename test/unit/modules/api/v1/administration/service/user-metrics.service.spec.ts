import { UserAdministrationMetricsService } from '@/modules/api/v1/administration/service/user-metrics.service';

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
      const service = new UserAdministrationMetricsService(
        { countForAdministration } as never,
        { countActiveSessions } as never,
        { countUserInitiated } as never,
      );

      await expect(service.read(new Date(asOf))).resolves.toEqual({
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
