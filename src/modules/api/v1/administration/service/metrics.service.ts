import { Injectable } from '@nestjs/common';
import { auditIntervalStart } from '@/modules/domain/audit/helpers/audit-interval';
import { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { UserService } from '@/modules/domain/identity/services/user.service';
import type { AuditAdministrationMetricsDto } from '../models/audit-metrics.model';
import type { UserAdministrationMetricsDto } from '../models/user-metrics.model';

const dayMilliseconds = 86_400_000;

@Injectable()
export class AdministrationMetricsService {
  public constructor(
    private readonly users: UserService,
    private readonly audit: AuditQueryService,
  ) {}

  public async readUsers(
    asOf = new Date(),
  ): Promise<UserAdministrationMetricsDto> {
    const year = asOf.getUTCFullYear();
    const month = asOf.getUTCMonth();
    const monthStarts = Array.from(
      { length: 12 },
      (_, index) => new Date(Date.UTC(year, month - 11 + index, 1)),
    );
    const { users, mfa, historicalTotals } =
      await this.users.countForAdministration(monthStarts.slice(1));
    const totals = [...historicalTotals, users.total];

    return {
      users: {
        ...users,
        population: monthStarts.map((date, index) => ({
          month: date.toISOString().slice(0, 7),
          total: totals[index] ?? 0,
        })),
      },
      mfa,
    };
  }

  public async readAudits(
    timeZone: string,
    asOf = new Date(),
  ): Promise<AuditAdministrationMetricsDto> {
    const currentInterval = auditIntervalStart(asOf);
    const lastYearStart = new Date(currentInterval);

    lastYearStart.setUTCFullYear(asOf.getUTCFullYear() - 1);
    // Preserve the time of day when clamping a leap-day anniversary.
    if (lastYearStart.getUTCMonth() !== asOf.getUTCMonth())
      lastYearStart.setUTCDate(0);

    const last7Start = new Date(
      currentInterval.getTime() - 7 * dayMilliseconds,
    );
    const last30Start = new Date(
      currentInterval.getTime() - 30 * dayMilliseconds,
    );
    const [{ startDate, endDate, dailyTotals }, totals] = await Promise.all([
      this.audit.calendarTotals(timeZone, asOf),
      this.audit.rollingTotals(
        lastYearStart,
        last30Start,
        last7Start,
        currentInterval,
      ),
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
