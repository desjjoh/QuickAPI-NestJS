import { ApiProperty } from '@nestjs/swagger';

class UserCountsDto {
  @ApiProperty()
  public readonly total!: number;

  @ApiProperty()
  public readonly netLast30Days!: number;

  @ApiProperty()
  public readonly netPrior30Days!: number;
}

class SessionCountsDto {
  @ApiProperty()
  public readonly active!: number;

  @ApiProperty()
  public readonly usersWithActiveSessions!: number;
}

class ActivityCountsDto {
  @ApiProperty()
  public readonly last30Days!: number;

  @ApiProperty()
  public readonly prior30Days!: number;
}

class MfaCountsDto {
  @ApiProperty()
  public readonly enabledUsers!: number;

  @ApiProperty()
  public readonly eligibleUsers!: number;
}

export class UserAdministrationMetricsDto {
  @ApiProperty({ type: UserCountsDto })
  public readonly users!: UserCountsDto;

  @ApiProperty({ type: SessionCountsDto })
  public readonly sessions!: SessionCountsDto;

  @ApiProperty({ type: ActivityCountsDto })
  public readonly activity!: ActivityCountsDto;

  @ApiProperty({ type: MfaCountsDto })
  public readonly mfa!: MfaCountsDto;
}
