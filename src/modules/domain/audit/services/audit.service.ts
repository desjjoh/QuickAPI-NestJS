import { applicationManager } from '@/common/helpers/transaction.helper';
import { RequestContext } from '@/common/store/request-context.store';
import { activeIdempotencyKey } from '@/common/store/idempotency-context.store';
import {
  BadRequestException,
  Injectable,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import { AuditDiffService } from './audit-diff.service';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { UserProfileEntity } from '@/modules/domain/identity/entities/profile.entity';
import { UserAddressEntity } from '@/modules/domain/identity/entities/address.entity';
import { UserPhoneEntity } from '@/modules/domain/identity/entities/phone.entity';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';
import { AccountStatusEntity } from '@/modules/domain/identity/entities/accountstatus.entity';
import { ImageEntity } from '@/modules/domain/media/entities/image.entity';
import { AuditEventEntity } from '../entities/audit-event.entity';
import { AuditRedactionService, AuditValue } from './audit-redaction.service';
import {
  AuditActorType,
  AuditEventDomain,
  AuditResourceType,
  AuditSource,
  AuditSubjectType,
} from '@/config/audit-events.config';
import { generateOperationId } from '@/common/helpers/nanoid.helper';
import { AuditRepository } from '../repositories/audit.repository';

export interface RecordAuditInput {
  /** Domain which owns and defines this event. */
  readonly domain: string;
  readonly event: string;
  /** Party which initiated the action. The ID may be null for anonymous/system actors. */
  readonly actorType: AuditActorType;
  readonly actorId?: string | null;
  /** Aggregate owner or party affected by the action. */
  readonly subjectType?: AuditSubjectType | null;
  readonly subjectId?: string | null;
  /** Specific object affected by the action. */
  readonly resourceType?: AuditResourceType | null;
  readonly resourceId?: string | null;
  readonly source: AuditSource;
  readonly metadata: Record<string, unknown>;
  readonly requestId?: string | null;
  readonly idempotencyKey?: string | null;
  readonly sessionId?: string | null;
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
  readonly httpMethod?: string | null;
  readonly route?: string | null;
  readonly occurredAt?: Date;
  /** Correlates multiple audit events belonging to one logical operation. */
  readonly operationId?: string;
  /** Persist a semantic event even when its redacted snapshots have no changes. */
  readonly meaningfulWithoutChanges?: boolean;
}

const MACHINE_KEY_PATTERN = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/;
const EVENT_PATTERN = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)+$/;
const ACTOR_TYPES: readonly AuditActorType[] = Object.values(AuditActorType);
const SOURCES: readonly AuditSource[] = Object.values(AuditSource);
const DOMAINS: readonly string[] = Object.values(AuditEventDomain);
const SUBJECT_TYPES: readonly AuditSubjectType[] =
  Object.values(AuditSubjectType);
const RESOURCE_TYPES: readonly AuditResourceType[] =
  Object.values(AuditResourceType);
// Only mapped audit resources may reach persistence. In particular, generic
// JSON payloads on unrelated system entities are not audit snapshots.
const RESOURCE_ENTITIES = {
  [AuditResourceType.IDENTITY_USER]: UserEntity,
  [AuditResourceType.IDENTITY_PROFILE]: UserProfileEntity,
  [AuditResourceType.IDENTITY_PHONE]: UserPhoneEntity,
  [AuditResourceType.IDENTITY_ADDRESS]: UserAddressEntity,
  [AuditResourceType.IDENTITY_IMAGE]: ImageEntity,
  [AuditResourceType.IDENTITY_SESSION]: UserSessionEntity,
  [AuditResourceType.IDENTITY_ROLE]: RoleEntity,
  [AuditResourceType.IDENTITY_ACCOUNT_STATUS]: AccountStatusEntity,
  [AuditResourceType.MEDIA_IMAGE]: ImageEntity,
} satisfies Record<AuditResourceType, new () => object>;
const MAX_JSON_BYTES = 64 * 1024;

@Injectable()
export class AuditService {
  public constructor(
    private readonly repository: AuditRepository,
    private readonly redaction: AuditRedactionService,
    private readonly requestContext: RequestContext,
    private readonly diffs: AuditDiffService,
  ) {}

  public record(
    input: RecordAuditInput,
    manager: EntityManager = applicationManager(this.repository.manager),
  ): Promise<AuditEventEntity | null> {
    this.validateBase(input);

    return this.persist(
      input,
      {
        before: {},
        after: { event: input.event },
        changes: { event: { before: null, after: input.event } },
      },
      manager,
    );
  }

  /** Capture immediately, while the caller still holds the original state. */
  public capture(before: object | null) {
    const beforeType = before?.constructor;
    const finish = this.diffs.captureBefore(before);

    return {
      record: (
        after: object | null,
        input: RecordAuditInput,
        manager: EntityManager = applicationManager(this.repository.manager),
      ): Promise<AuditEventEntity | null> => {
        this.validateBase(input);
        this.requiredString('resourceType', input.resourceType, 64);
        this.requiredString('resourceId', input.resourceId, 255);
        const expected = RESOURCE_ENTITIES[input.resourceType!];

        if (
          (beforeType && beforeType !== expected) ||
          (after && after.constructor !== expected) ||
          (!beforeType && !after)
        )
          throw new BadRequestException('Audit entity must match resourceType');
        const diff = finish(after);
        const changes = this.asRecord(diff.changes);

        if (!Object.keys(changes).length && !input.meaningfulWithoutChanges)
          return Promise.resolve(null);

        return this.persist(
          input,
          {
            before: this.asRecord(diff.before),
            after: this.asRecord(diff.after),
            changes,
          },
          manager,
        );
      },
    };
  }

  private async persist(
    input: RecordAuditInput,
    data: Pick<AuditEventEntity, 'before' | 'after' | 'changes'>,
    manager: EntityManager,
  ): Promise<AuditEventEntity> {
    const context = this.requestContext.getStore();
    const metadata = this.asRecord(
      this.redaction.redactMetadata(input.metadata),
    );

    this.enforcePayloadBounds(data.before, data.after, data.changes, metadata);

    const actorType = input.actorType ?? context?.actorType;
    const actorId = this.explicitOrContext(input, 'actorId', context?.actorId);
    const actorUserId =
      actorId &&
      (actorType === AuditActorType.USER ||
        actorType === AuditActorType.ADMIN) &&
      (await this.repository.actorExists(manager, actorId))
        ? actorId
        : null;

    const entity = this.repository.instantiate(manager, {
      ...data,
      event: input.event,
      actor_type: actorType,
      actor_id: actorId,
      actor_user_id: actorUserId,
      subject_type: input.subjectType ?? null,
      subject_id: input.subjectId ?? null,
      resource_type: input.resourceType ?? null,
      resource_id: input.resourceId ?? null,
      domain: input.domain,
      operation_id: input.operationId ?? generateOperationId(),
      idempotency_key: this.explicitOrContext(
        input,
        'idempotencyKey',
        activeIdempotencyKey() ?? undefined,
      ),
      request_id: this.explicitOrContext(
        input,
        'requestId',
        context?.requestId,
      ),
      session_id: this.explicitOrContext(
        input,
        'sessionId',
        context?.sessionId,
      ),
      ip_address: this.explicitOrContext(
        input,
        'ipAddress',
        context?.ipAddress,
      ),
      user_agent: this.explicitOrContext(
        input,
        'userAgent',
        context?.userAgent,
      ),
      http_method: this.explicitOrContext(
        input,
        'httpMethod',
        context?.method,
      )?.toUpperCase(),
      route: this.explicitOrContext(input, 'route', context?.normalizedRoute),
      source: input.source ?? context?.source,
      occurred_at: input.occurredAt ?? new Date(),
      metadata,
    });

    await this.repository.insert(manager, entity);

    return entity;
  }

  /** Explicit audit values, including null, take precedence over ambient context. */
  private explicitOrContext<K extends keyof RecordAuditInput>(
    input: RecordAuditInput,
    key: K,
    contextValue: string | undefined,
  ): string | null {
    const value = input[key] as string | null | undefined;

    return Object.prototype.hasOwnProperty.call(input, key) &&
      value !== undefined
      ? value
      : (contextValue ?? null);
  }

  private validateBase(input: RecordAuditInput): void {
    if (!input || typeof input !== 'object')
      throw new BadRequestException('audit input is required');
    if (
      ['before', 'after', 'changes', 'diff'].some((key) =>
        Object.hasOwn(input, key),
      )
    )
      throw new BadRequestException('Use capture() to record entity changes');

    this.requiredString('event', input.event, 128);
    this.requiredString('domain', input.domain, 64);

    if (!MACHINE_KEY_PATTERN.test(input.domain))
      throw new BadRequestException('domain must be a stable machine key');
    if (!DOMAINS.includes(input.domain))
      throw new BadRequestException('domain is invalid');
    if (!EVENT_PATTERN.test(input.event))
      throw new BadRequestException('event must be a stable machine key');
    if (!input.event.startsWith(`${input.domain}.`))
      throw new BadRequestException(
        'event must begin with the declared domain namespace',
      );
    if (!ACTOR_TYPES.includes(input.actorType))
      throw new BadRequestException('actorType is invalid');
    if (!SOURCES.includes(input.source))
      throw new BadRequestException('source is invalid');
    if (!Object.prototype.hasOwnProperty.call(input, 'metadata'))
      throw new BadRequestException('metadata is required');
    if (
      input.metadata === null ||
      typeof input.metadata !== 'object' ||
      Array.isArray(input.metadata)
    )
      throw new BadRequestException('metadata must be an object');

    this.optionalString('actorId', input.actorId, 255);
    this.optionalString('subjectType', input.subjectType, 64);

    if (input.subjectType != null && !SUBJECT_TYPES.includes(input.subjectType))
      throw new BadRequestException('subjectType is invalid');

    this.optionalString('subjectId', input.subjectId, 255);
    this.optionalString('resourceType', input.resourceType, 64);

    if (
      input.resourceType != null &&
      !RESOURCE_TYPES.includes(input.resourceType)
    )
      throw new BadRequestException('resourceType is invalid');

    this.optionalString('resourceId', input.resourceId, 255);
    this.optionalString('requestId', input.requestId, 64);
    this.optionalString('idempotencyKey', input.idempotencyKey, 128);
    if (
      input.idempotencyKey != null &&
      (!/^[\x21-\x7e]+$/.test(input.idempotencyKey) ||
        input.idempotencyKey.includes(','))
    )
      throw new BadRequestException('idempotencyKey is invalid');
    this.optionalString('sessionId', input.sessionId, 16);
    this.optionalString('ipAddress', input.ipAddress, 45);
    this.optionalString('userAgent', input.userAgent, 512);
    this.optionalString('httpMethod', input.httpMethod, 16);
    this.optionalString('route', input.route, 512);
    this.optionalString('operationId', input.operationId, 128);

    if (
      input.occurredAt !== undefined &&
      (!(input.occurredAt instanceof Date) ||
        Number.isNaN(input.occurredAt.getTime()))
    )
      throw new BadRequestException('occurredAt must be a valid Date');
  }

  private requiredString(name: string, value: unknown, max: number): void {
    if (typeof value !== 'string' || value.trim().length === 0)
      throw new BadRequestException(`${name} is required`);
    if (value.length > max)
      throw new BadRequestException(`${name} exceeds ${max} characters`);
  }

  private optionalString(name: string, value: unknown, max: number): void {
    if (value === undefined || value === null) return;
    this.requiredString(name, value, max);
  }

  private enforcePayloadBounds(...values: unknown[]): void {
    if (Buffer.byteLength(JSON.stringify(values)) > MAX_JSON_BYTES)
      throw new PayloadTooLargeException('audit payload exceeds 65536 bytes');
  }

  private asRecord(value: AuditValue): Record<string, AuditValue> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value
      : {};
  }
}
