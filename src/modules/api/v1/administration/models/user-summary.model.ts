import { ApiProperty } from '@nestjs/swagger';
import { PaginationDto } from '@/common/models/pagination.model';
import type { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { ImageDto } from '@/modules/domain/media/models/image.model';

class UserIdentitySummaryDto {
  @ApiProperty()
  public readonly email!: string;
}

class UserNameSummaryDto {
  @ApiProperty()
  public readonly first!: string;

  @ApiProperty()
  public readonly last!: string;
}

class UserAvatarSummaryDto {
  @ApiProperty()
  public readonly url!: string;
}

class UserMediaSummaryDto {
  @ApiProperty({ type: UserAvatarSummaryDto, nullable: true })
  public readonly avatar!: UserAvatarSummaryDto | null;
}

class UserProfileSummaryDto {
  @ApiProperty({ type: UserNameSummaryDto })
  public readonly name!: UserNameSummaryDto;

  @ApiProperty({ type: UserMediaSummaryDto })
  public readonly media!: UserMediaSummaryDto;
}

class UserReferenceSummaryDto {
  @ApiProperty()
  public readonly key!: string;

  @ApiProperty()
  public readonly label!: string;
}

export class UserAdministrationSummaryDto {
  @ApiProperty()
  public readonly id: string;

  @ApiProperty({ type: String, format: 'date-time' })
  public readonly createdAt: Date;

  @ApiProperty({
    minimum: 1,
    maximum: 4294967295,
    description:
      'Administration revision. Send as expected_version for updates or deletion.',
  })
  public readonly version: number;

  @ApiProperty({
    description:
      'Whether the current actor passes account protection checks for this user. Each action still requires its own permission.',
  })
  public readonly canManage: boolean;

  @ApiProperty({ type: UserIdentitySummaryDto })
  public readonly identity: UserIdentitySummaryDto;

  @ApiProperty({ type: UserProfileSummaryDto })
  public readonly profile: UserProfileSummaryDto;

  @ApiProperty({ type: [UserReferenceSummaryDto] })
  public readonly roles: UserReferenceSummaryDto[];

  @ApiProperty({ type: UserReferenceSummaryDto })
  public readonly status: UserReferenceSummaryDto;

  public constructor(user: UserEntity, canManage: boolean) {
    const { first, last } = user.profile.name;
    const { avatar } = user.profile.media;

    this.id = user.id;
    this.createdAt = user.createdAt;
    this.version = user.administration_version;
    this.canManage = canManage;
    this.identity = { email: user.identity.email };
    this.profile = {
      name: { first, last },
      media: {
        avatar: avatar
          ? { url: ImageDto.buildPublicUrl(avatar.storage_key) }
          : null,
      },
    };
    this.roles = user.roles?.map(({ key, label }) => ({ key, label })) ?? [];
    this.status = { key: user.status.key, label: user.status.label };
  }
}

export class UserAdministrationSummaryPageDto extends PaginationDto<UserAdministrationSummaryDto> {
  @ApiProperty({ type: [UserAdministrationSummaryDto] })
  declare public readonly data: UserAdministrationSummaryDto[];
}
