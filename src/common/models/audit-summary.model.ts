import { ApiProperty } from '@nestjs/swagger';
import { getBrowser, getOs } from '@/common/helpers/session-info.helper';
import { AuditActorType } from '@/config/audit-events.config';
import type { AuditEvent } from '@/modules/domain/audit/models/audit-query-result.model';
import type { SessionIpLocation } from '@/modules/system/geolocation/services/ip-location.service';
import { PaginationDto } from './pagination.model';

class AuditIpLocationSummaryDto {
  @ApiProperty({ type: String, nullable: true })
  public readonly city!: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly regionName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly regionCode!: string | null;
}

class AuditActorSummaryDto {
  @ApiProperty()
  public readonly name!: string;
}

export class AccountActivitySummaryDto {
  @ApiProperty()
  public readonly id: string;

  @ApiProperty()
  public readonly domain: string;

  @ApiProperty()
  public readonly event: string;

  @ApiProperty({ type: String, format: 'date-time' })
  public readonly occurredAt: Date;

  @ApiProperty({ type: String, nullable: true })
  public readonly ipAddress: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly browser: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly os: string | null;

  @ApiProperty({ type: AuditIpLocationSummaryDto })
  public readonly ipLocation: AuditIpLocationSummaryDto;

  public constructor(event: AuditEvent, location: SessionIpLocation) {
    this.id = event.id;
    this.domain = event.domain;
    this.event = event.event;
    this.occurredAt = new Date(event.occurredAt);
    this.ipAddress = event.ipAddress;
    this.browser = getBrowser(event.userAgent);
    this.os = getOs(event.userAgent);
    this.ipLocation = {
      city: location.city,
      regionName: location.regionName,
      regionCode: location.regionCode,
    };
  }
}

export class AuditSummaryDto extends AccountActivitySummaryDto {
  @ApiProperty({ type: String, nullable: true })
  public readonly actorId: string | null;

  @ApiProperty({ enum: AuditActorType })
  public readonly actorType: AuditActorType;

  @ApiProperty({ type: AuditActorSummaryDto, nullable: true })
  public readonly actorUser: AuditActorSummaryDto | null;

  public constructor(event: AuditEvent, location: SessionIpLocation) {
    super(event, location);
    this.actorId = event.actorId;
    this.actorType = event.actorType;
    this.actorUser = event.actorUser ? { name: event.actorUser.name } : null;
  }
}

export class AccountActivitySummaryPageDto extends PaginationDto<AccountActivitySummaryDto> {
  @ApiProperty({ type: [AccountActivitySummaryDto] })
  declare public readonly data: AccountActivitySummaryDto[];
}

export class AuditSummaryPageDto extends PaginationDto<AuditSummaryDto> {
  @ApiProperty({ type: [AuditSummaryDto] })
  declare public readonly data: AuditSummaryDto[];
}
