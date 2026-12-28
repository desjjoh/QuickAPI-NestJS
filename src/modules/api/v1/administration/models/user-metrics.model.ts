import { ApiProperty } from '@nestjs/swagger';

class AccountPopulationMonthDto {
  @ApiProperty({
    type: String,
    pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$',
    example: '2026-12',
    description: 'Calendar month in UTC, formatted as YYYY-MM.',
  })
  public readonly month!: string;

  @ApiProperty({ type: 'integer', minimum: 0 })
  public readonly total!: number;
}

class UserCountsDto {
  @ApiProperty({ type: 'integer', minimum: 0 })
  public readonly total!: number;

  @ApiProperty({
    type: [AccountPopulationMonthDto],
    minItems: 12,
    maxItems: 12,
    description:
      'Monthly account totals ordered from oldest to newest, including the current month to date.',
  })
  public readonly population!: readonly AccountPopulationMonthDto[];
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

  @ApiProperty({ type: MfaCountsDto })
  public readonly mfa!: MfaCountsDto;
}
