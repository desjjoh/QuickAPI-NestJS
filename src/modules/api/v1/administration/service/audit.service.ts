import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { IpLocationService } from '@/modules/system/geolocation/services/ip-location.service';
import {
  AuditEventDto,
  AuditSearchQueryDto,
} from '@/common/models/audit.model';
import {
  AuditSummaryDto,
  AuditSummaryPageDto,
} from '@/common/models/audit-summary.model';

@Injectable()
export class AuditAdministrationService {
  public constructor(
    private readonly queries: AuditQueryService,
    private readonly ipLocations: IpLocationService,
  ) {}

  public async search(
    query: AuditSearchQueryDto,
  ): Promise<AuditSummaryPageDto> {
    const result = await this.queries.query(query, undefined, {
      includeActorUsers: true,
    });
    const data = await Promise.all(
      result.data.map(async (event) => {
        const location = await this.ipLocations.resolveIp(event.ipAddress);

        return new AuditSummaryDto(event, location);
      }),
    );

    return new AuditSummaryPageDto(data, result.meta);
  }

  public async detail(id: string): Promise<AuditEventDto> {
    const event = await this.queries.findById(id, undefined, {
      includeActorUsers: true,
    });

    if (!event) throw new NotFoundException('Audit event not found.');
    const location = await this.ipLocations.resolveIp(event.ipAddress);

    return new AuditEventDto(event, location);
  }
}
