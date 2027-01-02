import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ACCOUNT_STATUS_KEYS } from '@/config/statuses.config';
import type { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { ImageDto } from '@/modules/domain/media/models/image.model';

export class AuditUserStatusDto {
  @ApiProperty({
    description: 'Authoritative account status key.',
    example: 'deleted',
  })
  public readonly key: string;
  @ApiProperty({ example: 'Deleted' })
  public readonly label: string;

  public constructor(user: UserEntity) {
    this.key = user.status.key;
    this.label = user.status.label;
    Object.freeze(this);
  }
}

export class AuditUserAvatarDto {
  @ApiProperty()
  public readonly id: string;
  @ApiProperty({ description: 'Public avatar display URL.' })
  public readonly url: string;

  public constructor(id: string, storageKey: string) {
    this.id = id;
    this.url = ImageDto.buildPublicUrl(storageKey);
    Object.freeze(this);
  }
}

/** The shared allowlisted user representation for administration audit views. */
export class AuditUserDto {
  @ApiProperty()
  public readonly id: string;
  @ApiProperty({
    description: 'Current preferred name, falling back to full name.',
  })
  public readonly name: string;
  @ApiProperty({
    type: String,
    description:
      'Current email, including the internal UUID address for a deleted account. Snapshot emails may reflect earlier addresses.',
  })
  public readonly email: string;
  @ApiPropertyOptional({ type: AuditUserAvatarDto, nullable: true })
  public readonly avatar: AuditUserAvatarDto | null;
  @ApiProperty({ type: AuditUserStatusDto })
  public readonly status: AuditUserStatusDto;

  public constructor(user: UserEntity) {
    const deleted = user.status.key === ACCOUNT_STATUS_KEYS.DELETED;
    const { first, last, preferred } = user.profile.name;
    const { avatar } = user.profile.media;

    this.id = user.id;
    this.name = preferred?.trim() || [first, last].filter(Boolean).join(' ');
    this.email = user.identity.email;
    this.avatar =
      !deleted && avatar?.id && avatar.storage_key
        ? new AuditUserAvatarDto(avatar.id, avatar.storage_key)
        : null;
    this.status = new AuditUserStatusDto(user);
    Object.freeze(this);
  }
}
