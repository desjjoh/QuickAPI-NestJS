import { BaseEntity } from '@/common/entities/base.entity';
import { Column, Entity, Index } from 'typeorm';

@Entity('audit_interval_totals')
@Index('IDX_audit_interval_totals_interval_start', ['interval_start'], {
  unique: true,
})
export class AuditIntervalTotalEntity extends BaseEntity {
  @Column({ type: 'datetime' })
  public readonly interval_start!: Date;

  @Column({ type: 'int', unsigned: true })
  public readonly event_count!: number;
}
