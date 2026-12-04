import { ApiProperty } from '@nestjs/swagger';

class AuditAdministrationTotalsDto {
  @ApiProperty({ type: 'integer', minimum: 0 })
  public readonly lastYear!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  public readonly last7Days!: number;

  @ApiProperty({ type: 'integer', minimum: 0 })
  public readonly last30Days!: number;
}

export class AuditAdministrationMetricsDto {
  @ApiProperty({ type: String, format: 'date' })
  public readonly startDate!: string;

  @ApiProperty({ type: String, format: 'date' })
  public readonly endDate!: string;

  @ApiProperty({
    type: 'object',
    description:
      'Recorded event counts keyed by date in the administrator’s profile time zone. Days without events are omitted.',
    additionalProperties: { type: 'integer', minimum: 1 },
  })
  public readonly counts!: Readonly<Record<string, number>>;

  @ApiProperty({ type: AuditAdministrationTotalsDto })
  public readonly totals!: AuditAdministrationTotalsDto;
}
