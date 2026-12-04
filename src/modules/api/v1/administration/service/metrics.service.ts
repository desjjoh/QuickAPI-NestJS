import { Injectable } from '@nestjs/common';
import { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { RefreshService } from '@/modules/domain/identity/services/refresh.service';
import { UserService } from '@/modules/domain/identity/services/user.service';
import type { AuditAdministrationMetricsDto } from '../models/audit-metrics.model';
import type { UserAdministrationMetricsDto } from '../models/user-metrics.model';

const dayMilliseconds = 86_400_000;

@Injectable()
export class AdministrationMetricsService {
  public constructor(
    private readonly users: UserService,
    private readonly sessions: RefreshService,
    private readonly audit: AuditQueryService,
  ) {}

  public async readUsers(
    asOf = new Date(),
  ): Promise<UserAdministrationMetricsDto> {
    const periodMs = 30 * 24 * 60 * 60 * 1000;
    const recentStart = new Date(asOf.getTime() - periodMs);
    const priorStart = new Date(recentStart.getTime() - periodMs);
    const [{ users, mfa }, sessions, last30Days, prior30Days] =
      await Promise.all([
        this.users.countForAdministration(priorStart, recentStart, asOf),
        this.sessions.countActiveSessions(asOf),
        this.audit.countUserInitiated(recentStart, asOf),
        this.audit.countUserInitiated(priorStart, recentStart),
      ]);

    return {
      users,
      sessions,
      activity: { last30Days, prior30Days },
      mfa,
    };
  }

  public async readAudits(
    timeZone: string,
    asOf = new Date(),
  ): Promise<AuditAdministrationMetricsDto> {
    const lastYearStart = new Date(asOf);

    lastYearStart.setUTCFullYear(asOf.getUTCFullYear() - 1);
    // Preserve the time of day when clamping a leap-day anniversary.
    if (lastYearStart.getUTCMonth() !== asOf.getUTCMonth())
      lastYearStart.setUTCDate(0);

    const last7Start = new Date(asOf.getTime() - 7 * dayMilliseconds);
    const last30Start = new Date(asOf.getTime() - 30 * dayMilliseconds);
    const [{ startDate, endDate, dailyTotals }, totals] = await Promise.all([
      this.audit.calendarTotals(timeZone, asOf),
      this.audit.rollingTotals(lastYearStart, last30Start, last7Start, asOf),
    ]);
    const counts = Object.fromEntries(
      dailyTotals.map(({ occurred_on, event_count }) => [
        occurred_on,
        event_count,
      ]),
    );

    return { startDate, endDate, counts, totals };
  }
}
