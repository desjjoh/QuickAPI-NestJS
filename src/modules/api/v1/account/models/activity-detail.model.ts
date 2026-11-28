import { ApiProperty } from '@nestjs/swagger';
import {
  getBrowser,
  getBrowserVersion,
  getDevice,
  getOs,
  getOsVersion,
} from '@/common/helpers/session-info.helper';
import type { AuditEvent } from '@/modules/domain/audit/models/audit-query-result.model';
import type { SessionIpLocation } from '@/modules/system/geolocation/services/ip-location.service';

class AccountActivityIpLocationDto {
  @ApiProperty({ type: String, nullable: true })
  public readonly city!: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly regionName!: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly regionCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly countryName!: string | null;
}

export class AccountActivityDetailDto {
  @ApiProperty()
  public readonly event: string;

  @ApiProperty({ type: String, format: 'date-time' })
  public readonly occurredAt: Date;

  @ApiProperty({ type: String, nullable: true })
  public readonly ipAddress: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly browser: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly browserVersion: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly device: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly os: string | null;

  @ApiProperty({ type: String, nullable: true })
  public readonly osVersion: string | null;

  @ApiProperty({ type: AccountActivityIpLocationDto })
  public readonly ipLocation: AccountActivityIpLocationDto;

  public constructor(event: AuditEvent, location: SessionIpLocation) {
    const { city, regionName, regionCode, countryName } = location;
    const { userAgent } = event;

    this.event = event.event;
    this.occurredAt = new Date(event.occurredAt);
    this.ipAddress = event.ipAddress;
    this.browser = getBrowser(userAgent);
    this.browserVersion = getBrowserVersion(userAgent);
    this.device = getDevice(userAgent);
    this.os = getOs(userAgent);
    this.osVersion = getOsVersion(userAgent);
    this.ipLocation = { city, regionName, regionCode, countryName };
  }
}
