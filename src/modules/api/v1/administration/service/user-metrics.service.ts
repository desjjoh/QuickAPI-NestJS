import { Injectable } from '@nestjs/common';
import { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { RefreshService } from '@/modules/domain/identity/services/refresh.service';
import { UserService } from '@/modules/domain/identity/services/user.service';
import type { UserAdministrationMetricsDto } from '../models/user-metrics.model';

@Injectable()
export class UserAdministrationMetricsService {
  public constructor(
    private readonly users: UserService,
    private readonly sessions: RefreshService,
    private readonly audit: AuditQueryService,
  ) {}

  public async read(asOf = new Date()): Promise<UserAdministrationMetricsDto> {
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
}
