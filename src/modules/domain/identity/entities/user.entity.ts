import {
  Entity,
  Index,
  Column,
  OneToOne,
  JoinTable,
  ManyToMany,
  JoinColumn,
  type Relation,
  ManyToOne,
  OneToMany,
} from 'typeorm';
import { Exclude, Type } from 'class-transformer';

import { BaseEntity } from '@/common/entities/base.entity';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';

import { UserProfileEntity } from './profile.entity';
import { UserSessionEntity } from './session.entity';
import { AccountStatusEntity } from '@/modules/domain/identity/entities/accountstatus.entity';
import { AccountTokenEntity } from './account-token.entity';
import { UserMfaSettingsEntity } from './mfa.entity';

class Metadata {
  /** Historical deletion time. The deleted account status is authoritative. */
  @Column({ type: 'datetime', precision: 3, nullable: true })
  public readonly deleted_at!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  public readonly last_sign_in!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  public readonly last_changed_email!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  public readonly last_changed_password!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  public readonly last_changed_mfa!: Date | null;

  @Column({ type: 'datetime', nullable: true })
  public readonly last_updated_at!: Date | null;

  @Column({ type: 'boolean', default: false })
  public readonly mfa_enabled!: boolean;
}

export type UserMetadata = Metadata;

export const createUserMetadata = (
  overrides: Partial<UserMetadata> = {},
): UserMetadata => ({
  deleted_at: null,
  last_sign_in: null,
  last_changed_email: null,
  last_changed_password: null,
  last_changed_mfa: null,
  last_updated_at: null,
  mfa_enabled: false,
  ...overrides,
});

class Identity {
  @Column({ type: 'varchar', length: 254 })
  public readonly email!: string;

  @Exclude()
  @Column({ type: 'text', nullable: true, default: null })
  public readonly password!: string | null;
}

@Entity('users')
@Index('IDX_users_email', ['identity.email'], { unique: true })
export class UserEntity extends BaseEntity {
  @Column({ type: 'int', unsigned: true, default: 1 })
  public readonly administration_version!: number;

  @Type(() => Identity)
  @Column(() => Identity, { prefix: false })
  public readonly identity!: Identity;

  @OneToMany(() => UserSessionEntity, (session) => session.user)
  public readonly sessions!: Relation<UserSessionEntity[]>;

  @OneToMany(
    () => AccountTokenEntity,
    (token: AccountTokenEntity) => token.user,
  )
  public readonly account_tokens!: Relation<AccountTokenEntity[]>;

  @OneToOne(() => UserMfaSettingsEntity, (settings) => settings.user)
  public readonly mfa_settings!: Relation<UserMfaSettingsEntity | null>;

  @OneToOne(
    () => UserProfileEntity,
    (profile: UserProfileEntity) => profile.user,
    {
      cascade: true,
      eager: true,
      nullable: false,
      onDelete: 'CASCADE',
    },
  )
  @JoinColumn({ name: 'profile_id', referencedColumnName: 'id' })
  public readonly profile!: Relation<UserProfileEntity>;

  @ManyToMany(() => RoleEntity, (role: RoleEntity) => role.users, {
    eager: true,
  })
  @JoinTable({
    name: 'user_roles',
    joinColumn: {
      name: 'user_id',
      referencedColumnName: 'id',
    },
    inverseJoinColumn: {
      name: 'role_id',
      referencedColumnName: 'id',
    },
  })
  public readonly roles?: Relation<RoleEntity[]>;

  @Column(() => Metadata, { prefix: false })
  public readonly metadata!: UserMetadata;

  @ManyToOne(
    () => AccountStatusEntity,
    (status: AccountStatusEntity) => status.users,
    {
      eager: true,
      nullable: false,
      onDelete: 'RESTRICT',
    },
  )
  @JoinColumn({ name: 'status_id', referencedColumnName: 'id' })
  public readonly status!: Relation<AccountStatusEntity>;
}
