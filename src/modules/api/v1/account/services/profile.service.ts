import { requireApplicationTransaction } from '@/common/helpers/transaction.helper';
import { avatarProcessingPolicy } from '@/modules/domain/media/policies/avatar-processing.policy';
import { imageUploadPolicy } from '@/config/image-upload.config';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DeepPartial, EntityManager } from 'typeorm';

import {
  IdentityAuditEvents,
  AuditResourceType,
  AuditSubjectType,
  AuditActorType,
  AuditEventDomain,
  AuditSource,
} from '@/config/audit-events.config';

import { AddressEntity } from '@/common/entities/address.entity';
import { PhoneEntity } from '@/common/entities/phone.entity';

import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { UserAddressEntity } from '@/modules/domain/identity/entities/address.entity';
import { UserPhoneEntity } from '@/modules/domain/identity/entities/phone.entity';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { UserDto } from '@/modules/domain/identity/models/user.model';
import { RefreshService } from '@/modules/domain/identity/services/refresh.service';
import { UserService } from '@/modules/domain/identity/services/user.service';
import { UserProfileService } from '@/modules/domain/identity/services/user-profile.service';
import { RegionEntity } from '@/modules/domain/library/entities/region.entity';
import { LibraryReferenceService } from '@/modules/domain/library/services/library-reference.service';
import {
  CreateImageInput,
  ImageService,
} from '@/modules/domain/media/services/image.service';

import { UpdateAddressDto } from '../models/updateAddress.model';
import { UpdatePhoneDto } from '../models/updatePhone.model';
import {
  UpdateProfileCountryDto,
  UpdateProfileDto,
  UpdateProfileTimezoneDto,
} from '../models/updateProfile.model';

@Injectable()
export class ProfileApiService {
  public constructor(
    private readonly userSvc: UserService,
    private readonly userProfileSvc: UserProfileService,
    private readonly imgSvc: ImageService,
    private readonly library: LibraryReferenceService,
    private readonly audit: AuditService,
    private readonly refreshSvc: RefreshService,
  ) {}

  public async updateProfile(
    user: UserEntity,
    session: UserSessionEntity,
    dto: UpdateProfileDto,
  ): Promise<UserDto> {
    const { manager } = requireApplicationTransaction();
    const current = await this.lockUser(manager, user.id);
    const audit = this.audit.capture(current.profile);
    const after = await this.userSvc.updateUser(
      current,
      {
        profile: {
          name: {
            first: dto.first_name,
            last: dto.last_name,
            preferred: dto.preferred_name,
          },
          personal: {
            dob: dto.dob,
            gender: { id: dto.gender_id },
            bio: dto.bio,
          },
        },
      },
      {},
      manager,
    );

    await audit.record(
      after.profile,
      this.auditInput(
        IdentityAuditEvents.PROFILE_PERSONAL_INFORMATION_CHANGED,
        AuditResourceType.IDENTITY_PROFILE,
        current.profile.id,
        user.id,
        false,
      ),
      manager,
    );

    return new UserDto(after, await this.refreshSvc.toSessionDto(session));
  }

  public async updateCountry(
    user: UserEntity,
    session: UserSessionEntity,
    dto: UpdateProfileCountryDto,
  ): Promise<UserDto> {
    return this.updateProfileRegion(
      user,
      session,
      IdentityAuditEvents.PROFILE_COUNTRY_CHANGED,
      { profile: { region: { country: { id: dto.country_id } } } },
    );
  }

  public async updateTimezone(
    user: UserEntity,
    session: UserSessionEntity,
    dto: UpdateProfileTimezoneDto,
  ): Promise<UserDto> {
    return this.updateProfileRegion(
      user,
      session,
      IdentityAuditEvents.PROFILE_TIMEZONE_CHANGED,
      { profile: { region: { timezone: { id: dto.timezone_id } } } },
    );
  }

  public async uploadAvatar(
    user: UserEntity,
    session: UserSessionEntity,
    file: Express.Multer.File,
  ): Promise<UserDto> {
    const { manager, lifecycle } = requireApplicationTransaction();
    const current = await this.lockUser(manager, user.id);
    const existing = current.profile.media.avatar ?? null;
    const audit = this.audit.capture(existing);
    const metadata: CreateImageInput = {
      file,
      alt_text: `Profile avatar for user id#${user.id}`,
      folder: 'users/avatars',
      processing: avatarProcessingPolicy,
      maxBytes: imageUploadPolicy.avatarMaxBytes,
    };
    const image = existing
      ? await this.imgSvc.update(
          { ...metadata, image: existing },
          manager,
          lifecycle,
        )
      : await this.imgSvc.create(metadata, manager, lifecycle);
    const after = await this.userSvc.updateUser(
      current,
      {
        profile: { media: { avatar: { id: image.id } } },
      },
      {},
      manager,
    );

    await audit.record(
      image,
      this.auditInput(
        existing
          ? IdentityAuditEvents.PROFILE_AVATAR_REPLACED
          : IdentityAuditEvents.PROFILE_AVATAR_ASSIGNED,
        AuditResourceType.IDENTITY_IMAGE,
        image.id,
        user.id,
        true,
      ),
      manager,
    );

    return new UserDto(after, await this.refreshSvc.toSessionDto(session));
  }

  public async removeAvatar(
    user: UserEntity,
    session: UserSessionEntity,
  ): Promise<UserDto> {
    const { manager, lifecycle } = requireApplicationTransaction();
    const current = await this.lockUser(manager, user.id);
    const avatar = current.profile.media.avatar;

    if (!avatar)
      throw new BadRequestException('User does not have an avatar to remove.');
    const audit = this.audit.capture(avatar);
    const avatarId = avatar.id;

    await this.userProfileSvc.clearAvatar(current.profile.id, manager);
    await this.imgSvc.remove(avatar, manager, lifecycle);
    await audit.record(
      null,
      this.auditInput(
        IdentityAuditEvents.PROFILE_AVATAR_REMOVED,
        AuditResourceType.IDENTITY_IMAGE,
        avatarId,
        user.id,
        true,
      ),
      manager,
    );
    const updated = await this.userSvc.findByIdOrFail(user.id, manager);

    return new UserDto(updated, await this.refreshSvc.toSessionDto(session));
  }

  public async updateAddress(
    user: UserEntity,
    session: UserSessionEntity,
    dto: UpdateAddressDto,
  ): Promise<UserDto> {
    const { manager } = requireApplicationTransaction();
    const region: RegionEntity | null = await this.library.findByIdAndCountry(
      manager,
      dto.region_id,
      dto.country_id,
    );

    if (!region)
      throw new BadRequestException(
        'Region must belong to the selected country.',
      );

    const current = await this.lockUser(manager, user.id);
    const address = current.profile.contact.address;
    const audit = this.audit.capture(address ?? null);
    const payload: DeepPartial<AddressEntity> = {
      ...(address ? { id: address.id } : {}),
      address_line_1: dto.address_line_1,
      address_line_2: dto.address_line_2 ?? null,
      city: dto.city,
      region: { id: dto.region_id },
      postal_code: dto.postal_code,
      country: { id: dto.country_id },
    };
    const after = await this.userSvc.updateUser(
      current,
      { profile: { contact: { address: payload } } },
      {},
      manager,
    );
    const result = after.profile.contact.address!;

    await audit.record(
      result,
      this.auditInput(
        address
          ? IdentityAuditEvents.PROFILE_ADDRESS_UPDATED
          : IdentityAuditEvents.PROFILE_ADDRESS_CREATED,
        AuditResourceType.IDENTITY_ADDRESS,
        result.id,
        user.id,
        true,
      ),
      manager,
    );

    return new UserDto(after, await this.refreshSvc.toSessionDto(session));
  }

  public async removeAddress(
    user: UserEntity,
    session: UserSessionEntity,
  ): Promise<UserDto> {
    return this.removeContact(user, session, 'address');
  }

  public async updatePhone(
    user: UserEntity,
    session: UserSessionEntity,
    dto: UpdatePhoneDto,
  ): Promise<UserDto> {
    const { manager } = requireApplicationTransaction();
    const current = await this.lockUser(manager, user.id);
    const phone = current.profile.contact.phone;
    const audit = this.audit.capture(phone ?? null);
    const after = await this.userSvc.updateUser(
      current,
      {
        profile: { contact: { phone: this.getPhonePayload(dto, phone) } },
      },
      {},
      manager,
    );
    const result = after.profile.contact.phone!;

    await audit.record(
      result,
      this.auditInput(
        phone
          ? IdentityAuditEvents.PROFILE_PHONE_UPDATED
          : IdentityAuditEvents.PROFILE_PHONE_CREATED,
        AuditResourceType.IDENTITY_PHONE,
        result.id,
        user.id,
        true,
      ),
      manager,
    );

    return new UserDto(after, await this.refreshSvc.toSessionDto(session));
  }

  public async removePhone(
    user: UserEntity,
    session: UserSessionEntity,
  ): Promise<UserDto> {
    return this.removeContact(user, session, 'phone');
  }

  private async updateProfileRegion(
    user: UserEntity,
    session: UserSessionEntity,
    event: IdentityAuditEvents,
    payload: DeepPartial<UserEntity>,
  ): Promise<UserDto> {
    const { manager } = requireApplicationTransaction();
    const current = await this.lockUser(manager, user.id);
    const audit = this.audit.capture(current.profile);
    const after = await this.userSvc.updateUser(current, payload, {}, manager);

    await audit.record(
      after.profile,
      this.auditInput(
        event,
        AuditResourceType.IDENTITY_PROFILE,
        current.profile.id,
        user.id,
      ),
      manager,
    );

    return new UserDto(after, await this.refreshSvc.toSessionDto(session));
  }

  private async removeContact(
    user: UserEntity,
    session: UserSessionEntity,
    kind: 'phone' | 'address',
  ): Promise<UserDto> {
    const { manager } = requireApplicationTransaction();
    const current = await this.lockUser(manager, user.id);
    const contact = current.profile.contact[kind];

    if (!contact)
      throw new BadRequestException(
        `User does not have an ${kind === 'address' ? 'address' : 'phone'} to remove.`,
      );
    const audit = this.audit.capture(contact);
    const contactId = contact.id;

    if (kind === 'address')
      await this.userProfileSvc.deleteAddress(
        contact as UserAddressEntity,
        manager,
      );
    else
      await this.userProfileSvc.deletePhone(
        contact as UserPhoneEntity,
        manager,
      );
    await audit.record(
      null,
      this.auditInput(
        kind === 'address'
          ? IdentityAuditEvents.PROFILE_ADDRESS_REMOVED
          : IdentityAuditEvents.PROFILE_PHONE_REMOVED,
        kind === 'address'
          ? AuditResourceType.IDENTITY_ADDRESS
          : AuditResourceType.IDENTITY_PHONE,
        contactId,
        user.id,
        true,
      ),
      manager,
    );
    const updated = await this.userSvc.findByIdOrFail(user.id, manager);

    return new UserDto(updated, await this.refreshSvc.toSessionDto(session));
  }

  private async lockUser(
    manager: EntityManager,
    id: string,
  ): Promise<UserEntity> {
    return this.userSvc.lockByIdOrFail(id, manager);
  }

  private auditInput(
    event: IdentityAuditEvents,
    resourceType: AuditResourceType,
    resourceId: string,
    userId: string,
    meaningfulWithoutChanges = false,
  ) {
    return {
      domain: AuditEventDomain.IDENTITY,
      event,
      actorType: AuditActorType.USER,
      actorId: userId,
      subjectType: AuditSubjectType.USER,
      subjectId: userId,
      resourceType,
      resourceId,
      source: AuditSource.HTTP,
      metadata: {},
      meaningfulWithoutChanges,
    };
  }

  private getPhonePayload(
    dto: UpdatePhoneDto,
    phone: PhoneEntity | null,
  ): DeepPartial<PhoneEntity> {
    return {
      ...(phone ? { id: phone.id } : {}),
      country: { id: dto.phone_country_id },
      phone_calling_code: dto.phone_calling_code,
      phone_national_number: dto.phone_national_number,
      phone_e164: dto.phone_e164,
    };
  }
}
