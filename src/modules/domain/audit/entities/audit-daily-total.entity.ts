import { BaseEntity } from '@/common/entities/base.entity';
import { Column, Entity, Index } from 'typeorm';

@Entity('audit_daily_totals')
@Index('IDX_audit_daily_totals_occurred_on', ['occurred_on'], { unique: true })
export class AuditDailyTotalEntity extends BaseEntity {
  @Column({ type: 'date' })
  public readonly occurred_on!: string;

  @Column({ type: 'int', unsigned: true })
  public readonly event_count!: number;
}
