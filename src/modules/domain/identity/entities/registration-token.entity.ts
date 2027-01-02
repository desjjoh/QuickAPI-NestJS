import { Exclude, Type } from 'class-transformer';
import { Column, Entity } from 'typeorm';

import { BaseEntity } from '@/common/entities/base.entity';

export class RegistrationTokenMetadata {
  public readonly email!: string;

  @Exclude()
  public readonly password!: string;

  public readonly profile!: {
    name: {
      first: string;
      last: string;
      preferred: null;
    };
    personal: {
      bio: null;
      dob: string;
      gender: { id: string };
    };
    region: {
      country: { id: string };
      timezone: { id: string };
    };
  };
}

@Entity('registration_tokens')
export class RegistrationTokenEntity extends BaseEntity {
  @Column({ type: 'varchar', length: 254 })
  public readonly email!: string;

  @Exclude()
  @Column({ type: 'varchar', length: 128 })
  public readonly token_hash!: string;

  @Column({ type: 'datetime' })
  public readonly expires_at!: Date;

  @Column({ type: 'datetime', nullable: true })
  public readonly consumed_at!: Date | null;

  @Exclude()
  @Column({ type: 'varchar', length: 128, nullable: true })
  public readonly mfa_code_hash!: string | null;

  @Column({ type: 'int', unsigned: true, default: 0 })
  public readonly failed_attempts!: number;

  @Column({ type: 'datetime', nullable: true })
  public readonly locked_at!: Date | null;

  @Type(() => RegistrationTokenMetadata)
  @Column({ type: 'json' })
  public readonly metadata!: RegistrationTokenMetadata;
}
