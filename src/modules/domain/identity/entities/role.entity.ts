import { Entity, Column, ManyToMany, JoinTable, type Relation } from 'typeorm';
import { BaseEntity } from '@/common/entities/base.entity';
import { PermissionEntity } from '@/modules/domain/identity/entities/permission.entity';

import { UserEntity } from '@/modules/domain/identity/entities/user.entity';

@Entity('roles')
export class RoleEntity extends BaseEntity {
  @Column({ type: 'varchar', length: 64, unique: true })
  public readonly key!: string;

  @Column({ type: 'text' })
  public readonly label!: string;

  @Column({ type: 'text', nullable: true, default: null })
  public readonly description!: string | null;

  @Column({ type: 'boolean', default: false })
  public readonly protected!: boolean;

  @ManyToMany(() => UserEntity, (user) => user.roles)
  public readonly users?: UserEntity[];

  @ManyToMany(
    () => PermissionEntity,
    (permission: PermissionEntity) => permission.roles,
    { eager: true },
  )
  @JoinTable({
    name: 'role_permissions',
    joinColumn: {
      name: 'role_id',
      referencedColumnName: 'id',
    },
    inverseJoinColumn: {
      name: 'permission_id',
      referencedColumnName: 'id',
    },
  })
  public readonly permissions?: Relation<PermissionEntity[]>;
}
