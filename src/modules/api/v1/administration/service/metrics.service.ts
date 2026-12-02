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
    asOf = new Date(),
  ): Promise<AuditAdministrationMetricsDto> {
    const end = new Date(asOf);

    end.setUTCHours(0, 0, 0, 0);

    const start = new Date(end);

    start.setUTCFullYear(start.getUTCFullYear() - 1);
    // Clamp a leap-day anniversary to the last day of February.
    if (start.getUTCMonth() !== end.getUTCMonth()) start.setUTCDate(0);

    const startDate = start.toISOString().slice(0, 10);
    const endDate = end.toISOString().slice(0, 10);
    const last7Start = new Date(end.getTime() - 6 * dayMilliseconds)
      .toISOString()
      .slice(0, 10);
    const last30Start = new Date(end.getTime() - 29 * dayMilliseconds)
      .toISOString()
      .slice(0, 10);
    const dailyTotals = await this.audit.dailyTotals(startDate, endDate);
    const counts: Record<string, number> = {};
    const totals = { lastYear: 0, last7Days: 0, last30Days: 0 };

    for (const { occurred_on: day, event_count: count } of dailyTotals) {
      counts[day] = count;
      // The calendar includes the anniversary as an additional tile.
      if (day > startDate) totals.lastYear += count;
      if (day >= last7Start) totals.last7Days += count;
      if (day >= last30Start) totals.last30Days += count;
    }

    return { startDate, endDate, counts, totals };
  }
}
