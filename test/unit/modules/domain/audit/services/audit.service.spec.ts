import { repositoryFixture } from '@/../test/helpers/repository.fixture';
import { AuditRepository } from '@/modules/domain/audit/repositories/audit.repository';
import {
  AuditEventDomain,
  AuditResourceType,
  AuditSubjectType,
} from '@/config/audit-events.config';
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import { RequestContext } from '@/common/store/request-context.store';
import { withIdempotencyKey } from '@/common/store/idempotency-context.store';
import { AuditEvent } from '@/modules/domain/audit/models/audit-query-result.model';
import * as nanoidHelper from '@/common/helpers/nanoid.helper';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { AuditRedactionService } from '@/modules/domain/audit/services/audit-redaction.service';

describe(AuditService.name, () => {
  let repository: {
    create: jest.Mock;
    insert: jest.Mock;
    query: jest.Mock;
    transaction: jest.Mock;
    exists: jest.Mock;
  };
  let redaction: AuditRedactionService;
  let context: RequestContext;
  let service: AuditService;

  const activity = {
    event: 'identity.sign_in.succeeded',
    domain: AuditEventDomain.IDENTITY,
    actorType: 'user' as const,
    actorId: 'user-1',
    subjectType: AuditSubjectType.USER,
    subjectId: 'user-1',
    source: 'http' as const,
    metadata: { reason: 'interactive', ignored: 'not retained' },
  };

  beforeEach(() => {
    repository = {
      exists: jest.fn().mockResolvedValue(false),
      create: jest.fn((_entity, value) => value as AuditEventEntity),
      insert: jest
        .fn()
        .mockResolvedValue({ identifiers: [], generatedMaps: [], raw: [] }),
      query: jest.fn().mockResolvedValue({}),
      transaction: jest.fn((work: (manager: EntityManager) => Promise<void>) =>
        work(repository as unknown as EntityManager),
      ),
    };
    redaction = new AuditRedactionService();
    context = new RequestContext();
    service = new AuditService(
      repositoryFixture(
        { manager: repository },
        AuditRepository,
        AuditEventEntity,
      ) as never,
      redaction,
      context,
    );
  });

  it('records nullable keys, explicit overrides and isolated active operation keys', async () => {
    expect((await service.record(activity))?.idempotency_key).toBeNull();
    const keyed = await withIdempotencyKey('original-key', () =>
      service.record(activity),
    );
    expect(keyed?.idempotency_key).toBe('original-key');
    expect(
      new AuditEvent({ ...keyed, occurred_at: new Date() } as AuditEventEntity)
        .idempotencyKey,
    ).toBe('original-key');
    expect(
      (
        await withIdempotencyKey('context-key', () =>
          service.record({ ...activity, idempotencyKey: null }),
        )
      )?.idempotency_key,
    ).toBeNull();
    expect(
      (await service.record({ ...activity, idempotencyKey: 'explicit-key' }))
        ?.idempotency_key,
    ).toBe('explicit-key');
    expect((await service.record(activity))?.idempotency_key).toBeNull();
  });

  it.each(['', 'two keys', 'a,b', 'x'.repeat(129), 'é'])(
    'rejects invalid explicit idempotency keys: %s',
    (idempotencyKey) => {
      expect(() => service.record({ ...activity, idempotencyKey })).toThrow(
        BadRequestException,
      );
      expect(repository.insert).not.toHaveBeenCalled();
    },
  );

  it('records an explicitly supplied activity after redacting metadata', async () => {
    const result = await service.record({
      ...activity,
      occurredAt: new Date('2026-12-24T14:37:29.123Z'),
    });

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        event: activity.event,
        domain: AuditEventDomain.IDENTITY,
        actor_type: 'user',
        actor_id: 'user-1',
        subject_type: 'user',
        subject_id: 'user-1',
        metadata: { reason: 'interactive' },
        before: {},
        after: { event: activity.event },
        changes: { event: { before: null, after: activity.event } },
      }),
    );
    expect(result).not.toHaveProperty('category');
    expect(repository.insert).toHaveBeenCalledWith(AuditEventEntity, result);
    expect(repository.transaction).toHaveBeenCalledTimes(1);
    expect(repository.query).toHaveBeenCalledWith(
      expect.stringContaining('ON DUPLICATE KEY UPDATE'),
      [expect.any(String), new Date('2026-12-24T14:30:00Z')],
    );
  });

  it.each(['user', 'admin'] as const)(
    'links an existing %s initiator, never the subject',
    async (actorType) => {
      repository.exists.mockResolvedValue(true);
      const result = await service.record({
        ...activity,
        actorType,
        subjectId: 'different-user',
      });
      expect(repository.exists).toHaveBeenCalledWith(expect.any(Function), {
        where: { id: activity.actorId },
      });
      expect(result).toMatchObject({
        actor_id: activity.actorId,
        actor_user_id: activity.actorId,
        subject_id: 'different-user',
      });
    },
  );

  it.each(['anonymous', 'service', 'system'] as const)(
    'does not link %s actors even when their IDs match a user',
    async (actorType) => {
      repository.exists.mockResolvedValue(true);
      const result = await service.record({ ...activity, actorType });
      expect(result).toMatchObject({
        actor_id: activity.actorId,
        actor_user_id: null,
      });
      expect(repository.exists).not.toHaveBeenCalled();
    },
  );

  it('retains an unresolved historical actor ID without an invalid foreign key', async () => {
    const result = await service.record(activity);
    expect(result).toMatchObject({
      actor_id: activity.actorId,
      actor_user_id: null,
    });
  });

  it('retains redacted snapshot context for tombstones while diffing only changed fields', async () => {
    const before = {
      id: 'user-1',
      profile: { name: { first: 'Pat', last: 'Person' } },
      identity: { email: 'original@example.test', password: 'private-hash' },
      status: { key: 'active' },
      metadata: { deleted_at: null },
    };
    const after = {
      ...before,
      identity: { email: 'deleted-random@users.invalid', password: null },
      status: { key: 'deleted' },
      metadata: { deleted_at: '2026-10-11T12:00:00.123Z' },
    };
    const result = await service.record({
      ...activity,
      event: 'identity.account.deleted',
      resourceType: AuditResourceType.IDENTITY_USER,
      resourceId: 'user-1',
      before,
      after,
      includeSnapshotContext: true,
    });
    expect(result?.before).toMatchObject({
      id: 'user-1',
      profile: before.profile,
      status: { key: 'active' },
      identity: { email: '[CHANGED]' },
    });
    expect(result?.after).toMatchObject({
      id: 'user-1',
      profile: before.profile,
      status: { key: 'deleted' },
      metadata: after.metadata,
    });
    expect(result?.changes).toMatchObject({
      status: { key: { before: 'active', after: 'deleted' } },
      identity: { email: { before: '[CHANGED]', after: '[CHANGED]' } },
    });
    expect(result?.changes).not.toHaveProperty('profile');
    expect(JSON.stringify(result)).not.toMatch(
      /original@example|deleted-random|private-hash/,
    );
  });

  it('generates a unique operation ID instead of reusing the request ID', async () => {
    jest
      .spyOn(nanoidHelper, 'generateOperationId')
      .mockReturnValueOnce('first-operation1')
      .mockReturnValueOnce('second-operation');
    await context.run(
      { requestId: 'shared-request', source: 'http' },
      async () => {
        await service.record(activity);
        await service.record({
          ...activity,
          event: 'identity.sign_out.succeeded',
        });
      },
    );

    const [first, second] = repository.create.mock.calls.map(
      ([, value]) => value as AuditEventEntity,
    );
    expect(first.request_id).toBe('shared-request');
    expect(second.request_id).toBe('shared-request');
    expect(first.operation_id).toHaveLength(16);
    expect(second.operation_id).toHaveLength(16);
    expect(first.operation_id).not.toBe(second.operation_id);
    expect(first.operation_id).not.toBe(first.request_id);
  });

  it('rejects an unenumerated resource type even without snapshots', () => {
    expect(() =>
      service.record({
        ...activity,
        event: 'identity.external_resource.observed',
        resourceType: 'future.external_resource' as never,
        resourceId: 'external-1',
      }),
    ).toThrow('resourceType is invalid');
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('records a semantic event with safe snapshots and field-level changes', async () => {
    const result = await service.record({
      ...activity,
      event: 'identity.profile.updated',
      resourceType: AuditResourceType.IDENTITY_PROFILE,
      resourceId: 'profile-1',
      before: { name: { first: 'Old' }, phone: '111', password: 'secret' },
      after: { name: { first: 'New' }, phone: '222', password: 'changed' },
    });

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        before: { name: { first: 'Old' } },
        after: { name: { first: 'New' } },
        changes: {
          name: {
            first: { before: 'Old', after: 'New' },
          },
        },
      }),
    );
    expect(result).not.toHaveProperty('category');
  });

  it('recursively redacts unified input across every JSON output column', async () => {
    const secrets = [
      'KnownPassword!23',
      '$2b$12$known-password-hash',
      '123456',
      'known-verification-token',
      'known-refresh-token',
      'known-mfa-secret',
      'known-cookie',
      'known-authorization',
      'known-request-body',
      'known-exception-detail',
      'known-postmark-key',
      'known-r2-secret',
      'known-crypto-key',
      'known-api-key',
    ];

    await service.record({
      ...activity,
      event: 'identity.user.updated',
      resourceType: AuditResourceType.IDENTITY_USER,
      resourceId: 'user-1',
      metadata: {
        password: secrets[0],
        verification_code: secrets[2],
        refresh_token: secrets[4],
        mfa_secret: secrets[5],
        cookie: secrets[6],
        authorization: secrets[7],
        request_body: secrets[8],
        exception: secrets[9],
        postmark_api_key: secrets[10],
        r2_secret: secrets[11],
        encryption_key: secrets[12],
        api_credential: secrets[13],
        ip: '203.0.113.42',
        user_agent: 'private browser fingerprint',
      },
      before: {
        id: 'user-1',
        identity: { email: 'old@example.test', password: secrets[0] },
        metadata: { mfa_enabled: false, reset_code: secrets[2] },
        token_hash: secrets[1],
      },
      after: {
        id: 'user-1',
        identity: { email: 'new@example.test', password: secrets[1] },
        metadata: { mfa_enabled: true, verification_code: secrets[2] },
        access_token: secrets[3],
      },
    });

    const [, stored] = repository.insert.mock.calls[0] as [
      typeof AuditEventEntity,
      AuditEventEntity,
    ];
    for (const column of [
      stored.before,
      stored.after,
      stored.changes,
      stored.metadata,
    ]) {
      const serialized = JSON.stringify(column);
      for (const secret of secrets) expect(serialized).not.toContain(secret);
    }
    expect(stored.before).toEqual({
      identity: { email: '[CHANGED]' },
      metadata: { mfa_enabled: false },
    });
    expect(stored.after).toEqual({
      identity: { email: '[CHANGED]' },
      metadata: { mfa_enabled: true },
    });

    expect(stored.metadata).toMatchObject({
      ip: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      user_agent: '[CHANGED]',
    });
  });

  it('does not persist an entity record without a meaningful safe change', async () => {
    const result = await service.record({
      ...activity,
      event: 'identity.user.roles_changed',
      resourceType: AuditResourceType.IDENTITY_USER,
      resourceId: 'user-1',
      before: { id: 'user-1', roles: ['role-2', 'role-1'] },
      after: { id: 'user-1', roles: ['role-1', 'role-2'] },
    });

    expect(result).toBeNull();
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.insert).not.toHaveBeenCalled();
  });

  it('persists an explicitly meaningful event even when snapshots do not change', async () => {
    await service.record({
      ...activity,
      event: 'identity.profile.reviewed',
      resourceType: AuditResourceType.IDENTITY_PROFILE,
      resourceId: 'profile-1',
      before: { name: { first: 'Same' } },
      after: { name: { first: 'Same' } },
      meaningfulWithoutChanges: true,
      operationId: 'operation-1',
    });

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        operation_id: 'operation-1',
        before: {},
        after: {},
        changes: {},
      }),
    );
  });

  it('rejects a lone snapshot and snapshots without a registered resource policy', () => {
    expect(() => service.record({ ...activity, before: {} })).toThrow(
      'before and after must be supplied together',
    );
    expect(() =>
      service.record({
        ...activity,
        resourceType: 'unregistered' as never,
        resourceId: 'resource-1',
        before: {},
        after: {},
      }),
    ).toThrow('resourceType is invalid');
  });

  it.each([
    ['event', { event: '' }],
    ['domain', { domain: '' }],
    ['actorType', { actorType: undefined }],
    ['source', { source: undefined }],
    ['metadata', { metadata: undefined }],
  ])('rejects a missing %s', (_name, override) => {
    expect(() => service.record({ ...activity, ...override } as never)).toThrow(
      BadRequestException,
    );
    expect(repository.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid domain format', { domain: 'Identity' }],
    [
      'unsupported domain',
      { domain: 'future', event: 'future.action.completed' },
    ],
    ['invalid event format', { event: 'identity.profile-UPDATED' }],
    [
      'event outside the declared domain namespace',
      { event: 'store.product.updated' },
    ],
  ])('rejects %s', (_name, override) => {
    expect(() => service.record({ ...activity, ...override } as never)).toThrow(
      BadRequestException,
    );
    expect(repository.insert).not.toHaveBeenCalled();
  });

  it.each([
    ['subjectType', { subjectType: 'identity.user' }],
    ['resourceType', { resourceType: 'user' }],
  ])('rejects an unenumerated %s', (name, override) => {
    expect(() => service.record({ ...activity, ...override } as never)).toThrow(
      `${name} is invalid`,
    );
    expect(repository.insert).not.toHaveBeenCalled();
  });

  it('enriches an activity from the active request context', async () => {
    await new Promise<void>((resolve, reject) => {
      context.run(
        {
          requestId: 'request-1',
          method: 'post',
          ipAddress: '127.0.0.1',
          actorId: 'context-user',
          sessionId: 'session-1',
          userAgent: 'test-agent',
          actorType: 'user',
          source: 'http',
          normalizedRoute: '/api/users/:id',
        },
        () => {
          service
            .record({ ...activity, actorId: undefined })
            .then(() => resolve())
            .catch(reject);
        },
      );
    });

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        actor_id: 'context-user',
        session_id: 'session-1',
        request_id: 'request-1',
        operation_id: expect.any(String),
        ip_address: '127.0.0.1',
        user_agent: 'test-agent',
        http_method: 'POST',
        route: '/api/users/:id',
      }),
    );

    expect(repository.create.mock.calls[0][1].operation_id).not.toBe(
      'request-1',
    );
  });

  it('prefers explicit audit input over active context values', async () => {
    await context.run(
      {
        requestId: 'context-request',
        sessionId: 'context-session',
        actorId: 'context-user',
        actorType: 'anonymous',
        source: 'queue',
        normalizedRoute: '/context/:id',
      },
      () =>
        service.record({
          ...activity,
          requestId: 'explicit-request',
          sessionId: 'explicit-session',
          actorId: 'explicit-user',
          actorType: 'admin',
          source: 'system',
          route: '/explicit/:id',
        }),
    );

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        request_id: 'explicit-request',
        session_id: 'explicit-session',
        actor_id: 'explicit-user',
        source: 'system',
        route: '/explicit/:id',
      }),
    );
  });

  it('allows an explicit null actor ID to override authenticated context', async () => {
    await context.run(
      {
        requestId: 'context-request',
        actorId: 'authenticated-user',
        actorType: 'user',
        source: 'http',
      },
      () =>
        service.record({
          ...activity,
          actorType: 'service',
          actorId: null,
          subjectType: AuditSubjectType.USER,
          subjectId: 'represented-user',
          source: 'service',
        }),
    );

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        actor_type: 'service',
        actor_id: null,
        subject_type: 'user',
        subject_id: 'represented-user',
        source: 'service',
      }),
    );
  });

  it('normalizes relation objects to a stable, unique ID list', async () => {
    await service.record({
      ...activity,
      event: 'identity.user.roles_changed',
      resourceType: AuditResourceType.IDENTITY_USER,
      resourceId: 'user-1',
      before: { roles: [{ id: 'role-b' }, { id: 'role-a' }] },
      after: { roles: ['role-c', 'role-a', 'role-c'] },
    });

    expect(repository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.objectContaining({
        before: { roles: ['role-a', 'role-b'] },
        after: { roles: ['role-a', 'role-c'] },
      }),
    );
  });

  it('uses the transaction manager repository when supplied', async () => {
    const transactionRepository = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn().mockResolvedValue({}),
      exists: jest.fn().mockResolvedValue(true),
      create: jest.fn((_entity, value) => value as AuditEventEntity),
      insert: jest.fn().mockResolvedValue({}),
    };
    const manager = transactionRepository as unknown as EntityManager;

    await service.record(activity, manager);

    expect(transactionRepository.create).toHaveBeenCalledWith(
      AuditEventEntity,
      expect.any(Object),
    );
    expect(transactionRepository.insert).toHaveBeenCalledTimes(1);
    expect(transactionRepository.query).toHaveBeenCalledTimes(1);
    expect(repository.transaction).not.toHaveBeenCalled();
    expect(repository.insert).not.toHaveBeenCalled();
  });

  it('propagates repository failures to the caller', async () => {
    repository.insert.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(service.record(activity)).rejects.toThrow(
      'database unavailable',
    );
    expect(repository.query).not.toHaveBeenCalled();
  });

  it('rejects a payload that remains oversized after redaction', async () => {
    jest.spyOn(redaction, 'redactMetadata').mockReturnValue({
      reason: 'x'.repeat(70_000),
    });
    await expect(service.record(activity)).rejects.toBeInstanceOf(
      PayloadTooLargeException,
    );
    expect(repository.insert).not.toHaveBeenCalled();
  });
});
