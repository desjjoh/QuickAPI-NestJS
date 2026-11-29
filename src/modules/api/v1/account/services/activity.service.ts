import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditActorType } from '@/config/audit-events.config';
import { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { IpLocationService } from '@/modules/system/geolocation/services/ip-location.service';
import { AccountActivitySearchQueryDto } from '@/common/models/audit.model';
import {
  AccountActivitySummaryDto,
  AccountActivitySummaryPageDto,
} from '@/common/models/audit-summary.model';
import { AccountActivityDetailDto } from '../models/activity-detail.model';

@Injectable()
export class ActivityApiService {
  public constructor(
    private readonly auditQueries: AuditQueryService,
    private readonly ipLocations: IpLocationService,
  ) {}

  public async findForUser(
    user: UserEntity,
    query: AccountActivitySearchQueryDto,
  ): Promise<AccountActivitySummaryPageDto> {
    const result = await this.auditQueries.query({
      actorType: AuditActorType.USER,
      actorId: user.id,
      domain: query.domain,
      event: query.event,
      occurredFrom: query.occurredFrom,
      occurredTo: query.occurredTo,
      sort: query.sort,
      order: query.order,
      page: query.page,
      take: query.take,
    });
    const data = await Promise.all(
      result.data.map(async (event) => {
        const location = await this.ipLocations.resolveIp(event.ipAddress);

        return new AccountActivitySummaryDto(event, location);
      }),
    );

    return new AccountActivitySummaryPageDto(data, result.meta);
  }

  public async detail(
    user: UserEntity,
    id: string,
  ): Promise<AccountActivityDetailDto> {
    const event = await this.auditQueries.findByIdForUserActor(id, user.id);

    if (!event) throw new NotFoundException('Activity record not found.');

    const location = await this.ipLocations.resolveIp(event.ipAddress);

    return new AccountActivityDetailDto(event, location);
  }
}
