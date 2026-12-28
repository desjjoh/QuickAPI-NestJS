import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { jest } from '@jest/globals';

import {
  AuditActorType,
  AuditEventDomain,
  AuditSource,
  AuditSubjectType,
  IdentityAuditEvents,
} from '@/config/audit-events.config';

import { PermissionEntity } from '@/modules/domain/identity/entities/permission.entity';
import { RoleEntity } from '@/modules/domain/identity/entities/role.entity';
import { ROLE_KEYS } from '@/modules/domain/identity/seeders/role.seeder';
import { AccountStatusEntity } from '@/modules/domain/identity/entities/accountstatus.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { drainStorageCleanup } from '../../helpers/storage-cleanup';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { UserService } from '@/modules/domain/identity/services/user.service';
import { ImageEntity } from '@/modules/domain/media/entities/image.entity';
import { IdempotencyEntity } from '@/modules/system/idempotency/entities/idempotency.entity';
import {
  StorageService,
  PutStorageObjectInput,
} from '@/modules/system/storage/types/storage.types';
import { TimezoneEntity } from '@/modules/domain/library/entities/time-zone.entity';
import { AuditIntervalTotalEntity } from '@/modules/domain/audit/entities/audit-interval-total.entity';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import { AuditQueryService } from '@/modules/domain/audit/services/audit-query.service';
import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { AdministrationMetricsService } from '@/modules/api/v1/administration/service/metrics.service';
import { EmailService } from '@/modules/system/email/services/email.service';

import {
  acquireCsrf,
  CapturingEmailService,
  registrationPayload,
  REGISTRATION_ROOT,
} from '../authentication/authentication-e2e.helpers';
import {
  setupTestSuite,
  teardownTestSuite,
  TestSuite,
} from '../../helpers/test-app';

const ROOT = '/api/v1/administration/users';
const AUDIT_METRICS_PATH = '/api/v1/administration/metrics/audits';
type Auth = { authorization: string };

class MemoryStorage extends StorageService {
  public readonly objects = new Map<string, Buffer>();
  public async putObject(input: PutStorageObjectInput) {
    this.objects.set(input.key, Buffer.from(input.body));
    return {
      key: input.key,
      url: `memory://${input.key}`,
      contentType: input.contentType,
      sizeBytes: Buffer.byteLength(input.body),
    };
  }
  public async deleteObject({ key }: { key: string }): Promise<void> {
    this.objects.delete(key);
  }
  public async objectExists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }
}

describe('user administration authorization and lifecycle', () => {
  let suite: TestSuite;
  let app: INestApplication;
  let email: CapturingEmailService;
  let storage: MemoryStorage;

  beforeAll(async () => {
    email = new CapturingEmailService();
    storage = new MemoryStorage();
    suite = await setupTestSuite((builder) =>
      builder
        .overrideProvider(EmailService)
        .useValue(email)
        .overrideProvider(StorageService)
        .useValue(storage)
        .overrideProvider(getOptionsToken())
        .useValue({
          skipIf: () => true,
          throttlers: [{ name: 'default', limit: 1, ttl: 60_000 }],
        }),
    );
    app = suite.app;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    storage.objects.clear();
    email.clear();
    await suite.resetDatabase();
  });
  afterAll(async () => teardownTestSuite(suite));

  async function register(
    address: string,
    timezoneId?: string,
  ): Promise<UserEntity> {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const pending = await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send({
        ...(await registrationPayload(suite.dataSource)),
        ...(timezoneId && { timezone_id: timezoneId }),
        email: address,
      })
      .expect(201);
    const challenge = pending.body.challenge_id as string;
    await agent
      .post(`${REGISTRATION_ROOT}/confirm`)
      .set('x-csrf-token', csrf)
      .send({
        challenge_id: challenge,
        code: email.verificationCodeFor(challenge),
      })
      .expect(200);
    return suite.dataSource
      .getRepository(UserEntity)
      .findOneOrFail({ where: { identity: { email: address } } });
  }

  async function grant(
    user: UserEntity,
    roleKey: string,
    permissionKeys: string[],
  ) {
    const permissions = permissionKeys.length
      ? await suite.dataSource
          .getRepository(PermissionEntity)
          .createQueryBuilder('permission')
          .where('permission.key IN (:...keys)', { keys: permissionKeys })
          .getMany()
      : [];
    expect(permissions).toHaveLength(permissionKeys.length);
    const role = await suite.dataSource.getRepository(RoleEntity).save(
      suite.dataSource.getRepository(RoleEntity).create({
        key: roleKey,
        label: roleKey,
        description: 'E2E only',
        permissions,
      }),
    );
    await assignRole(user, role);
    return role;
  }

  async function assignRole(user: UserEntity, role: RoleEntity) {
    await suite.dataSource
      .createQueryBuilder()
      .relation(UserEntity, 'roles')
      .of(user.id)
      .add(role.id);
  }

  async function signIn(address: string): Promise<Auth> {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const response = await agent
      .post('/api/v1/authentication/sign-in')
      .set('x-csrf-token', csrf)
      .send({ email: address, password: 'Valid!Pass1' })
      .expect(201);
    return { authorization: `Bearer ${response.body.access_token as string}` };
  }

  it('distinguishes missing authentication from insufficient permissions', async () => {
    const none = await register('none@example.test');
    const unrelated = await register('unrelated@example.test');
    await grant(none, 'e2e-none', []);
    await grant(unrelated, 'e2e-unrelated', ['update_account']);
    await suite.dataSource.getRepository(UserSessionEntity).clear();

    await request(app.getHttpServer()).get(ROOT).expect(401);
    await request(app.getHttpServer())
      .get(ROOT)
      .set(await signIn('none@example.test'))
      .expect(403);
    await request(app.getHttpServer())
      .get(ROOT)
      .set(await signIn('unrelated@example.test'))
      .expect(403);
  });

  it('sorts status keys in both directions before paginating search results', async () => {
    const reader = await register('status-sort-reader@example.test');
    const first = await register('status-sort-first@example.test');
    const second = await register('status-sort-second@example.test');
    const disabled = await register('status-sort-disabled@example.test');
    const locked = await register('status-sort-locked@example.test');
    const deleted = await register('status-sort-deleted@example.test');
    await register('excluded@example.test');
    await grant(reader, 'e2e-status-sort-reader', ['read_users']);

    const users = suite.dataSource.getRepository(UserEntity);
    const statuses = suite.dataSource.getRepository(AccountStatusEntity);
    for (const [user, key] of [
      [disabled, 'disabled'],
      [locked, 'locked'],
      [deleted, 'deleted'],
    ] as const) {
      const status = await statuses.findOneByOrFail({ key });
      await users.update(user.id, { status: { id: status.id } });
    }

    const auth = await signIn(reader.identity.email);
    async function list(order: 'ASC' | 'DESC') {
      const rows: Array<{ id: string; status: { key: string } }> = [];
      for (const page of [1, 2, 3]) {
        const response = await request(app.getHttpServer())
          .get(ROOT)
          .set(auth)
          .query({
            search: 'status-sort-',
            sort: 'status',
            order,
            take: 2,
            page,
          })
          .expect(200);
        expect(response.body.meta.itemCount).toBe(5);
        rows.push(...response.body.data);
      }
      return rows;
    }

    const ascending = await list('ASC');
    const descending = await list('DESC');
    expect(ascending.map(({ status }) => status.key)).toEqual([
      'active',
      'active',
      'active',
      'disabled',
      'locked',
    ]);
    expect(descending.map(({ status }) => status.key)).toEqual([
      'locked',
      'disabled',
      'active',
      'active',
      'active',
    ]);

    const activeIds = ascending.slice(0, 3).map(({ id }) => id);
    const descendingActiveIds = descending.slice(2).map(({ id }) => id);
    expect(activeIds).toEqual([first.id, reader.id, second.id]);
    expect(descendingActiveIds).toEqual([second.id, reader.id, first.id]);
  });

  it('returns the account total, UTC population history, and MFA counts only to callers with read_users', async () => {
    const reader = await register('summary-reader@example.test');
    const member = await register('summary-member@example.test');
    const disabled = await register('summary-disabled@example.test');
    const deleted = await register('summary-deleted@example.test');
    await grant(reader, 'e2e-summary-reader', ['read_users']);

    const auth = await signIn(reader.identity.email);
    const denied = await signIn(member.identity.email);
    const users = suite.dataSource.getRepository(UserEntity);
    const statuses = suite.dataSource.getRepository(AccountStatusEntity);
    await users.update(reader.id, {
      createdAt: new Date('2026-09-30T23:59:59.999Z'),
    });
    await users.update(member.id, {
      createdAt: new Date('2026-10-01T00:00:00Z'),
      metadata: { mfa_enabled: true },
    });
    await users.update(disabled.id, {
      createdAt: new Date('2026-12-08T04:00:00Z'),
      status: { id: (await statuses.findOneByOrFail({ key: 'disabled' })).id },
      metadata: { mfa_enabled: true },
    });
    await users.update(deleted.id, {
      createdAt: new Date('2026-09-01T00:00:00Z'),
      status: { id: (await statuses.findOneByOrFail({ key: 'deleted' })).id },
      metadata: {
        deleted_at: new Date('2026-10-01T00:00:00Z'),
        mfa_enabled: true,
      },
    });

    const metrics = app.get(AdministrationMetricsService);
    const read = metrics.readUsers.bind(metrics);
    jest
      .spyOn(metrics, 'readUsers')
      .mockImplementation(() => read(new Date('2026-12-08T05:00:00Z')));
    const server = app.getHttpServer();
    const path = '/api/v1/administration/metrics/users';
    await request(server).get(path).expect(401);
    await request(server).get(path).set(denied).expect(403);
    const response = await request(server).get(path).set(auth).expect(200);
    expect(response.body).toEqual({
      users: {
        total: 3,
        population: [
          ...Array.from({ length: 8 }, (_, index) => ({
            month: `2026-0${index + 1}`,
            total: 0,
          })),
          { month: '2026-09', total: 2 },
          { month: '2026-10', total: 2 },
          { month: '2026-11', total: 2 },
          { month: '2026-12', total: 3 },
        ],
      },
      mfa: { enabledUsers: 1, eligibleUsers: 2 },
    });
    await request(server).get(`${ROOT}/${member.id}`).set(auth).expect(200);
  });

  it('requires search_audit and groups calendar tiles by the saved time zone', async () => {
    const reader = await register('audit-metrics-reader@example.test');
    const utc = await suite.dataSource
      .getRepository(TimezoneEntity)
      .findOneByOrFail({ key: 'UTC' });
    const utcReader = await register('audit-metrics-utc@example.test', utc.id);
    const unrelated = await register('audit-metrics-unrelated@example.test');
    await grant(reader, 'e2e-audit-metrics-reader', ['search_audit']);
    await grant(utcReader, 'e2e-audit-metrics-utc-reader', ['search_audit']);
    await grant(unrelated, 'e2e-audit-metrics-unrelated', [
      'read_users',
      'read_audit_detail',
    ]);
    const allowed = await signIn('audit-metrics-reader@example.test');
    const utcAuth = await signIn('audit-metrics-utc@example.test');
    const denied = await signIn('audit-metrics-unrelated@example.test');
    await suite.dataSource.getRepository(AuditEventEntity).clear();
    await suite.dataSource.getRepository(AuditIntervalTotalEntity).clear();
    const audit = app.get(AuditService);
    const record = (occurredAt: string) =>
      audit.record({
        domain: AuditEventDomain.IDENTITY,
        event: 'identity.audit_totals.test',
        actorType: AuditActorType.SYSTEM,
        source: AuditSource.SERVICE,
        occurredAt: new Date(occurredAt),
        metadata: {},
      });

    for (const instant of [
      '2025-11-30T23:59:59.999Z',
      '2025-12-01T02:47:59.999Z',
      '2025-12-01T02:48:00.000Z',
      '2026-11-01T02:47:59.999Z',
      '2026-11-01T02:48:00.000Z',
      '2026-11-01T04:00:00.000Z',
      '2026-11-02T04:59:59.999Z',
      '2026-11-02T05:00:00.000Z',
      '2026-11-24T02:47:59.999Z',
      '2026-11-24T02:48:00.000Z',
      '2026-12-01T02:47:59.999Z',
      '2026-12-01T02:48:00.000Z',
      '2026-12-02T00:00:00.000Z',
    ])
      await record(instant);

    // Simulate archived events. The calendar and summaries must survive.
    await suite.dataSource.getRepository(AuditEventEntity).clear();
    const metrics = app.get(AdministrationMetricsService);
    const read = metrics.readAudits.bind(metrics);
    const asOf = new Date('2026-11-30T21:48:00-05:00');
    jest
      .spyOn(metrics, 'readAudits')
      .mockImplementation((timeZone) => read(timeZone, asOf));
    const server = app.getHttpServer();

    await request(server).get(AUDIT_METRICS_PATH).expect(401);
    await request(server).get(AUDIT_METRICS_PATH).set(denied).expect(403);
    const response = await request(server)
      .get(AUDIT_METRICS_PATH)
      .set(allowed)
      .expect(200);
    expect(response.body).toEqual({
      startDate: '2025-11-30',
      endDate: '2026-11-30',
      counts: {
        '2025-11-30': 3,
        '2026-10-31': 2,
        '2026-11-01': 2,
        '2026-11-02': 1,
        '2026-11-23': 2,
        '2026-11-30': 2,
      },
      totals: { lastYear: 11, last7Days: 4, last30Days: 9 },
    });

    const utcResponse = await request(server)
      .get(AUDIT_METRICS_PATH)
      .set(utcAuth)
      .expect(200);
    expect(utcResponse.body).toEqual({
      startDate: '2025-12-01',
      endDate: '2026-12-01',
      counts: {
        '2025-12-01': 2,
        '2026-11-01': 3,
        '2026-11-02': 2,
        '2026-11-24': 2,
        '2026-12-01': 2,
      },
      totals: response.body.totals,
    });

    await record('2026-12-01T00:00:00Z');

    const updated = await request(server)
      .get(AUDIT_METRICS_PATH)
      .set(allowed)
      .expect(200);
    expect(updated.body).toEqual({
      ...response.body,
      counts: { ...response.body.counts, '2026-11-30': 3 },
      totals: { lastYear: 12, last7Days: 5, last30Days: 10 },
    });
  });

  it('returns an error when audit metrics cannot be read and recovers on retry', async () => {
    const reader = await register('audit-metrics-retry@example.test');
    await grant(reader, 'e2e-audit-metrics-retry', ['search_audit']);
    const auth = await signIn('audit-metrics-retry@example.test');
    await suite.dataSource.getRepository(AuditEventEntity).clear();
    await suite.dataSource.getRepository(AuditIntervalTotalEntity).clear();
    const rollingTotals = jest
      .spyOn(app.get(AuditQueryService), 'rollingTotals')
      .mockRejectedValueOnce(new Error('Audit totals read failed'));
    const server = app.getHttpServer();

    await request(server).get(AUDIT_METRICS_PATH).set(auth).expect(500);
    const retry = await request(server)
      .get(AUDIT_METRICS_PATH)
      .set(auth)
      .expect(200);

    expect(rollingTotals).toHaveBeenCalledTimes(2);
    expect(retry.body).toMatchObject({
      counts: {},
      totals: { lastYear: 0, last7Days: 0, last30Days: 0 },
    });
  });

  it('returns an empty calendar on the administrator’s local leap day', async () => {
    const reader = await register('audit-metrics-empty@example.test');
    await grant(reader, 'e2e-audit-metrics-empty', ['search_audit']);
    const auth = await signIn('audit-metrics-empty@example.test');
    await suite.dataSource.getRepository(AuditEventEntity).clear();
    await suite.dataSource.getRepository(AuditIntervalTotalEntity).clear();
    const metrics = app.get(AdministrationMetricsService);
    const read = metrics.readAudits.bind(metrics);
    const asOf = new Date('2024-03-01T02:48:00Z');
    jest
      .spyOn(metrics, 'readAudits')
      .mockImplementation((timeZone) => read(timeZone, asOf));

    const response = await request(app.getHttpServer())
      .get(AUDIT_METRICS_PATH)
      .set(auth)
      .expect(200);
    expect(response.body).toEqual({
      startDate: '2023-02-28',
      endDate: '2024-02-29',
      counts: {},
      totals: { lastYear: 0, last7Days: 0, last30Days: 0 },
    });
  });

  it('allows the exact read permission to list and inspect users', async () => {
    const reader = await register('reader@example.test');
    const target = await register('target@example.test');
    const { key: avatarKey } = await assignAvatar(target);
    await grant(reader, 'e2e-reader', ['read_users']);
    await suite.dataSource.getRepository(UserSessionEntity).clear();
    const auth = await signIn('reader@example.test');
    const list = await request(app.getHttpServer())
      .get(ROOT)
      .set(auth)
      .expect(200);
    const detail = await request(app.getHttpServer())
      .get(`${ROOT}/${target.id}`)
      .set(auth)
      .expect(200);
    expect(detail.body).toMatchObject({
      id: target.id,
      identity: { email: 'target@example.test' },
      profile: {
        name: { preferred: null },
        personal: expect.any(Object),
        contact: expect.any(Object),
        region: expect.any(Object),
        media: { avatar: { storage_key: avatarKey, filename: 'avatar.png' } },
      },
      roles: expect.arrayContaining([
        expect.objectContaining({
          key: 'user',
          permissions: expect.any(Array),
        }),
      ]),
      status: { description: expect.any(String) },
      metadata: expect.any(Object),
      session: null,
      updatedAt: expect.any(String),
    });
    expect(
      list.body.data.find((item: { id: string }) => item.id === target.id),
    ).toEqual({
      id: target.id,
      createdAt: detail.body.createdAt,
      version: target.administration_version,
      identity: { email: 'target@example.test' },
      profile: {
        name: {
          first: target.profile.name.first,
          last: target.profile.name.last,
        },
        media: { avatar: { url: detail.body.profile.media.avatar.url } },
      },
      roles: detail.body.roles.map(
        ({ key, label }: { key: string; label: string }) => ({
          key,
          label,
        }),
      ),
      status: { key: target.status.key, label: target.status.label },
    });
    expect(
      list.body.data.find((item: { id: string }) => item.id === reader.id)
        .profile.media,
    ).toEqual({ avatar: null });
  });

  it('documents the response schemas for list and detail routes', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
      {
        deepScanRoutes: true,
      },
    );
    const cases = [
      [
        '/api/v1/account/activity',
        'AccountActivitySummaryPageDto',
        'AccountActivitySummaryDto',
        'AccountActivityDetailDto',
      ],
      [
        '/api/v1/administration/audits',
        'AuditSummaryPageDto',
        'AuditSummaryDto',
        'AuditEventDto',
      ],
      [
        ROOT,
        'UserAdministrationSummaryPageDto',
        'UserAdministrationSummaryDto',
        'UserAdministrationDto',
      ],
    ];

    expect(
      document.paths['/api/v1/administration/metrics/users']?.get?.responses[
        '200'
      ],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/UserAdministrationMetricsDto' },
        },
      },
    });

    expect(
      document.paths[AUDIT_METRICS_PATH]?.get?.responses['200'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: {
            $ref: '#/components/schemas/AuditAdministrationMetricsDto',
          },
        },
      },
    });

    for (const [path, page, row, detail] of cases) {
      expect(document.paths[path]?.get?.responses['200']).toMatchObject({
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${page}` },
          },
        },
      });
      expect(document.components?.schemas?.[page]).toMatchObject({
        properties: {
          data: {
            type: 'array',
            items: { $ref: `#/components/schemas/${row}` },
          },
          meta: { allOf: [{ $ref: '#/components/schemas/PaginationMeta' }] },
        },
      });
      expect(
        document.paths[`${path}/{id}`]?.get?.responses['200'],
      ).toMatchObject({
        content: {
          'application/json': {
            schema: { $ref: `#/components/schemas/${detail}` },
          },
        },
      });
    }
  });
  it('does not expose the retired user edit route', async () => {
    const admin = await register('retired-edit-admin@example.test');
    const target = await register('retired-edit-target@example.test');
    await grant(admin, 'e2e-retired-edit-admin', ['has_all_permissions']);
    const auth = await signIn('retired-edit-admin@example.test');
    await request(app.getHttpServer())
      .patch(`${ROOT}/${target.id}`)
      .set(auth)
      .send({
        expected_version: target.administration_version,
        role_ids: [],
        reason_code: 'access_review',
      })
      .expect(404);
  });

  it('denies Administrators and allows System Administrators to remove an unprotected account', async () => {
    const reader = await register('reader@example.test');
    const deleter = await register('deleter@example.test');
    const target = await register('target@example.test');
    const roles = suite.dataSource.getRepository(RoleEntity);
    await assignRole(
      reader,
      await roles.findOneByOrFail({ key: ROLE_KEYS.ADMINISTRATOR }),
    );
    await assignRole(
      deleter,
      await roles.findOneByOrFail({ key: ROLE_KEYS.SYSTEM_ADMINISTRATOR }),
    );
    await suite.dataSource.getRepository(UserSessionEntity).clear();
    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .send({
        expected_version: target.administration_version,
        reason_code: 'user_request',
      })
      .expect(401);
    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .set(await signIn('reader@example.test'))
      .send({
        expected_version: target.administration_version,
        reason_code: 'user_request',
      })
      .expect(403);
    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .set(await signIn('deleter@example.test'))
      .send({})
      .expect(422);
    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .set(await signIn('deleter@example.test'))
      .send({
        expected_version: target.administration_version,
        reason_code: 'user_request',
      })
      .expect(204);
    expect(
      await suite.dataSource
        .getRepository(UserEntity)
        .findOneBy({ id: target.id }),
    ).toMatchObject({
      metadata: { deleted_at: expect.any(Date) },
      identity: { password: null },
    });
  });

  it('protects System Administrator accounts from removal and self-deletion', async () => {
    const actor = await register('system-remover@example.test');
    const target = await register('protected-system@example.test');
    const role = await suite.dataSource
      .getRepository(RoleEntity)
      .findOneByOrFail({
        key: ROLE_KEYS.SYSTEM_ADMINISTRATOR,
      });
    await assignRole(actor, role);
    await assignRole(target, role);

    const auth = await signIn('system-remover@example.test');
    await request(app.getHttpServer())
      .post(ROOT + '/' + target.id + '/delete')
      .set(auth)
      .send({
        expected_version: target.administration_version,
        reason_code: 'user_request',
      })
      .expect(403);

    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    await agent
      .post('/api/v1/account/delete')
      .set(auth)
      .set('x-csrf-token', csrf)
      .send({ password: 'Valid!Pass1' })
      .expect(403);

    const users = suite.dataSource.getRepository(UserEntity);
    for (const user of [actor, target]) {
      const current = await users.findOneByOrFail({ id: user.id });
      expect(current.status.key).toBe('active');
      expect(current.metadata.deleted_at).toBeNull();
    }
  });

  it('rejects stale deletion and allows deletion with the current revision', async () => {
    const first = await register('version-first@example.test');
    const target = await register('version-target@example.test');
    await grant(first, 'e2e-version-first', ['read_users', 'delete_users']);
    const auth = await signIn('version-first@example.test');
    const { key, image } = await assignAvatar(target);
    const cleanup = jest.spyOn(storage, 'deleteObject');
    const detail = await request(app.getHttpServer())
      .get(`${ROOT}/${target.id}`)
      .set(auth)
      .expect(200);
    const version = detail.body.version as number;
    expect(version).toBe(target.administration_version);
    const list = await request(app.getHttpServer())
      .get(ROOT)
      .set(auth)
      .expect(200);
    expect(list.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: target.id, version }),
      ]),
    );
    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .set(auth)
      .send({ reason_code: 'user_request' })
      .expect(422);
    const disabled = await suite.dataSource
      .getRepository(AccountStatusEntity)
      .findOneByOrFail({ key: 'disabled' });
    const committed = await app
      .get(UserService)
      .updateUser(target, { status: { id: disabled.id } });
    expect(committed.administration_version).toBe(version + 1);
    const audits = suite.dataSource.getRepository(AuditEventEntity);

    // An unrelated write from a stale object must not rewind administration state.
    await app
      .get(UserService)
      .updateUser(target, { metadata: { last_updated_at: new Date() } });
    const afterActivity = await suite.dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ id: target.id });
    expect(afterActivity.administration_version).toBe(version + 1);
    expect(afterActivity.status.id).toBe(committed.status.id);
    expect(afterActivity.roles!.map((role) => role.id).sort()).toEqual(
      committed.roles!.map((role) => role.id).sort(),
    );
    expect(afterActivity.profile.media.avatar!.id).toBe(image.id);

    const remove = (expected_version: number) =>
      request(app.getHttpServer())
        .post(`${ROOT}/${target.id}/delete`)
        .set(auth)
        .set('Idempotency-Key', 'version-delete')
        .send({ expected_version, reason_code: 'user_request' });
    await remove(version).expect(409);
    expect(cleanup).not.toHaveBeenCalled();
    expect(storage.objects.has(key)).toBe(true);
    expect(
      await audits.countBy({
        event: IdentityAuditEvents.ADMIN_USER_DELETED,
        resource_id: target.id,
      }),
    ).toBe(0);
    expect(
      await suite.dataSource
        .getRepository(IdempotencyEntity)
        .countBy({ operation: 'identity.administration.user.delete' }),
    ).toBe(0);
    await remove(version + 1).expect(204);
    expect((await remove(version + 1).expect(204)).text).toBe('');
    await drainStorageCleanup(app);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(storage.objects.has(key)).toBe(false);
    expect(
      await audits.countBy({
        event: IdentityAuditEvents.ADMIN_USER_DELETED,
        resource_id: target.id,
      }),
    ).toBe(1);
  }, 30_000);

  async function assignAvatar(target: UserEntity) {
    const key = `avatars/${target.id}.png`;
    storage.objects.set(key, Buffer.from('fixture'));
    const image = await suite.dataSource.getRepository(ImageEntity).save(
      suite.dataSource.getRepository(ImageEntity).create({
        storage_key: key,
        filename: 'avatar.png',
        mime_type: 'image/png',
        size_bytes: 7,
        width: 1,
        height: 1,
      }),
    );
    await app
      .get(UserService)
      .updateUser(target, { profile: { media: { avatar: { id: image.id } } } });
    return { key, image };
  }

  it('replays concurrent deletion as bodyless 204 with one retained audit and one durable avatar cleanup', async () => {
    const admin = await register('delete-replay-admin@example.test');
    const target = await register('delete-replay-target@example.test');
    await grant(admin, 'e2e-idempotent-delete', ['delete_users']);
    const auth = await signIn('delete-replay-admin@example.test');
    const { key, image } = await assignAvatar(target);
    const cleanup = jest.spyOn(storage, 'deleteObject');
    const remove = () =>
      request(app.getHttpServer())
        .post(`${ROOT}/${target.id}/delete`)
        .set(auth)
        .set('Idempotency-Key', 'delete')
        .send({
          expected_version: target.administration_version,
          reason_code: 'user_request',
        });
    const responses = await Promise.all([remove(), remove()]);
    expect(
      responses.every((response) => [204, 409].includes(response.status)),
    ).toBe(true);
    expect(responses.some((response) => response.status === 204)).toBe(true);
    expect((await remove().expect(204)).text).toBe('');
    expect(
      await suite.dataSource
        .getRepository(UserEntity)
        .findOneBy({ id: target.id }),
    ).toMatchObject({
      metadata: { deleted_at: expect.any(Date) },
      identity: { password: null },
    });
    expect(
      await suite.dataSource
        .getRepository(ImageEntity)
        .findOneBy({ id: image.id }),
    ).toBeNull();
    await drainStorageCleanup(app);
    expect(storage.objects.has(key)).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    const events = await suite.dataSource
      .getRepository(AuditEventEntity)
      .findBy({
        event: IdentityAuditEvents.ADMIN_USER_DELETED,
        resource_id: target.id,
      });
    expect(events).toHaveLength(1);
    expect(events[0].before).toMatchObject({ id: target.id });
    expect(events[0].actor_id).toBe(admin.id);
    const tombstone = await suite.dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ id: target.id });
    expect(events[0]).toMatchObject({
      subject_id: target.id,
      resource_id: target.id,
      before: {
        status: { key: 'active' },
        identity: { email: '[CHANGED]' },
        metadata: { deleted_at: null },
        profile: { media: { avatar_id: image.id } },
      },
      after: {
        id: target.id,
        status: { key: 'deleted' },
        identity: { email: '[CHANGED]' },
        metadata: { deleted_at: tombstone.metadata.deleted_at!.toISOString() },
        profile: { media: { avatar_id: null } },
      },
      changes: {
        profile: { media: { avatar_id: { before: image.id, after: null } } },
        identity: { email: { before: '[CHANGED]', after: '[CHANGED]' } },
      },
    });
    expect(JSON.stringify(events[0])).not.toContain(target.identity.email);
    const record = await suite.dataSource
      .getRepository(IdempotencyEntity)
      .findOneByOrFail({ operation: 'identity.administration.user.delete' });
    expect(record.response_status).toBe(204);
    expect(record.response_body).toBeNull();
    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .set(auth)
      .set('Idempotency-Key', 'delete')
      .send({
        expected_version: target.administration_version,
        reason_code: 'policy_enforcement',
      })
      .expect(409);
  });

  it('rolls back keyed deletion and preserves storage when audit persistence fails', async () => {
    const admin = await register('delete-rollback-admin@example.test');
    const target = await register('delete-rollback-target@example.test');
    await grant(admin, 'e2e-idempotent-delete-rollback', ['delete_users']);
    const auth = await signIn('delete-rollback-admin@example.test');
    const { key, image } = await assignAvatar(target);
    const cleanup = jest.spyOn(storage, 'deleteObject');
    const audit = jest
      .spyOn(app.get(AuditService), 'record')
      .mockRejectedValueOnce(new Error('audit failed'));
    const remove = () =>
      request(app.getHttpServer())
        .post(`${ROOT}/${target.id}/delete`)
        .set(auth)
        .set('Idempotency-Key', 'rollback')
        .send({
          expected_version: target.administration_version,
          reason_code: 'user_request',
        });
    await remove().expect(500);
    audit.mockRestore();
    expect(
      await suite.dataSource
        .getRepository(UserEntity)
        .findOneBy({ id: target.id }),
    ).toMatchObject({
      identity: { email: target.identity.email },
      status: { key: 'active' },
      metadata: { deleted_at: null },
    });
    expect(
      await suite.dataSource
        .getRepository(ImageEntity)
        .findOneBy({ id: image.id }),
    ).not.toBeNull();
    expect(storage.objects.has(key)).toBe(true);
    expect(cleanup).not.toHaveBeenCalled();
    expect(
      await suite.dataSource.getRepository(IdempotencyEntity).count(),
    ).toBe(0);
    expect(
      await suite.dataSource.getRepository(AuditEventEntity).count({
        where: {
          event: IdentityAuditEvents.ADMIN_USER_DELETED,
          resource_id: target.id,
        },
      }),
    ).toBe(0);
    await remove().expect(204);
    await drainStorageCleanup(app);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('returns lean actor users with explicit tombstone status and preserves audits after physical actor removal', async () => {
    const viewer = await register('actor-viewer@example.test');
    const actor = await register('actor-display@example.test');
    const subject = await register('actor-subject@example.test');
    await grant(viewer, 'e2e-actor-audit-display', [
      'delete_users',
      'search_audit',
      'read_audit_detail',
      'read_administration_user_activity',
    ]);
    const auth = await signIn('actor-viewer@example.test');
    const { image } = await assignAvatar(actor);
    const audits = app.get(AuditService);
    const input = {
      event: IdentityAuditEvents.ADMIN_USER_UPDATED,
      domain: 'identity',
      actorType: AuditActorType.ADMIN,
      actorId: actor.id,
      subjectType: AuditSubjectType.USER,
      subjectId: subject.id,
      source: AuditSource.HTTP,
      metadata: {},
    } as const;
    const event = (await audits.record(input))!;
    const detail = () =>
      request(app.getHttpServer())
        .get(`/api/v1/administration/audits/${event.id}`)
        .set(auth);
    const active = await detail().expect(200);
    expect(event.actor_user_id).toBe(actor.id);
    expect(active.body.actorUser).toMatchObject({
      id: actor.id,
      email: actor.identity.email,
      avatar: { id: image.id, url: expect.any(String) },
      status: { key: 'active', label: 'Active' },
    });
    expect(Object.keys(active.body.actorUser).sort()).toEqual([
      'avatar',
      'email',
      'id',
      'name',
      'status',
    ]);
    expect(Object.keys(active.body.actorUser.avatar).sort()).toEqual([
      'id',
      'url',
    ]);
    expect(JSON.stringify(active.body.actorUser)).not.toMatch(
      /password|roles|permissions|tokens|storage_key|dob|phone/,
    );
    // Non-user actors are never linked, even if their identifier matches a user.
    const service = (await audits.record({
      ...input,
      actorType: AuditActorType.SERVICE,
    }))!;
    const missing = (await audits.record({
      ...input,
      actorId: 'missing-user-id',
    }))!;
    expect(service.actor_user_id).toBeNull();
    expect(missing.actor_user_id).toBeNull();
    await request(app.getHttpServer())
      .post(`${ROOT}/${actor.id}/delete`)
      .set(auth)
      .send({
        expected_version: actor.administration_version,
        reason_code: 'user_request',
      })
      .expect(204);
    const deleted = await detail().expect(200);
    const tombstone = await suite.dataSource
      .getRepository(UserEntity)
      .findOneByOrFail({ id: actor.id });
    expect(tombstone.identity.email).toMatch(
      /^deleted-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@users\.invalid$/,
    );
    expect(deleted.body.actorUser).toEqual({
      id: actor.id,
      name: active.body.actorUser.name,
      email: tombstone.identity.email,
      avatar: null,
      status: { key: 'deleted', label: 'Deleted' },
    });
    expect(JSON.stringify(deleted.body)).not.toContain(actor.identity.email);
    expect(deleted.body.actorId).toBe(actor.id);
    const page = await request(app.getHttpServer())
      .get('/api/v1/administration/audits')
      .set(auth)
      .query({ actorId: actor.id })
      .expect(200);
    expect(
      page.body.data.find((item: { id: string }) => item.id === event.id),
    ).toEqual({
      id: event.id,
      domain: event.domain,
      event: event.event,
      occurredAt: deleted.body.occurredAt,
      ipAddress: null,
      browser: null,
      os: null,
      ipLocation: { city: null, regionName: null, regionCode: null },
      actorId: actor.id,
      actorType: AuditActorType.ADMIN,
      actorUser: { name: active.body.actorUser.name },
    });
    expect(
      page.body.data.find((item: { id: string }) => item.id === service.id)
        .actorUser,
    ).toBeNull();
    const activity = await request(app.getHttpServer())
      .get(`${ROOT}/${subject.id}/activity`)
      .set(auth)
      .expect(200);
    expect(
      activity.body.data.find((item: { id: string }) => item.id === event.id),
    ).toMatchObject({
      actorUser: deleted.body.actorUser,
      subjectId: subject.id,
      changes: expect.any(Object),
      metadata: expect.any(Object),
      ipLocation: { resolvedAt: expect.any(String), source: 'unknown' },
    });
    // Exercise the FK fallback only in this disposable database: tombstoning normally retains the row.
    await suite.dataSource.getRepository(UserEntity).delete(actor.id);
    const retained = await suite.dataSource
      .getRepository(AuditEventEntity)
      .findOneByOrFail({ id: event.id });
    expect(retained.actor_id).toBe(actor.id);
    expect(retained.actor_user_id).toBeNull();
    const unresolved = await detail().expect(200);
    expect(unresolved.body.actorId).toBe(actor.id);
    expect(unresolved.body.actorUser).toBeNull();
    const relation = suite.dataSource
      .getMetadata(AuditEventEntity)
      .relations.find((item) => item.propertyName === 'actor_user')!;
    expect(relation.isEager).toBe(false);
    expect(relation.isCascadeRemove).toBe(false);
    expect(relation.onDelete).toBe('SET NULL');
  });

  it('requires the dedicated permission and returns only activity for the route subject', async () => {
    const auditor = await register('activity-auditor@example.test');
    const ordinaryReader = await register('activity-reader@example.test');
    const target = await register('activity-target@example.test');
    const other = await register('activity-other@example.test');
    await grant(auditor, 'e2e-activity-auditor', [
      'read_administration_user_activity',
    ]);
    await grant(ordinaryReader, 'e2e-ordinary-reader', ['read_users']);
    await suite.dataSource.getRepository(UserSessionEntity).clear();

    await request(app.getHttpServer())
      .get(`${ROOT}/${target.id}/activity`)
      .set(await signIn('activity-reader@example.test'))
      .expect(403);

    const audit = app.get(AuditService);
    await audit.record({
      domain: 'identity',
      event: IdentityAuditEvents.PASSWORD_CHANGED,
      actorType: 'user',
      actorId: target.id,
      subjectType: AuditSubjectType.USER,
      subjectId: target.id,
      source: 'service',
      metadata: {},
      occurredAt: new Date('2026-04-03T00:00:00.000Z'),
    });
    await audit.record({
      domain: 'identity',
      event: IdentityAuditEvents.ADMIN_USER_UPDATED,
      actorType: 'admin',
      actorId: auditor.id,
      subjectType: AuditSubjectType.USER,
      subjectId: target.id,
      source: 'service',
      metadata: {},
      occurredAt: new Date('2026-04-02T00:00:00.000Z'),
    });
    await audit.record({
      domain: 'identity',
      event: IdentityAuditEvents.SESSION_REVOKED,
      actorType: 'user',
      actorId: other.id,
      subjectType: AuditSubjectType.USER,
      subjectId: other.id,
      source: 'service',
      metadata: {},
      occurredAt: new Date('2026-04-01T00:00:00.000Z'),
    });

    const response = await request(app.getHttpServer())
      .get(`${ROOT}/${target.id}/activity?actor=${auditor.id}`)
      .set(await signIn('activity-auditor@example.test'))
      .expect(200);
    expect(response.body).toEqual({
      data: [
        expect.objectContaining({
          event: IdentityAuditEvents.ADMIN_USER_UPDATED,
          actorType: 'admin',
          actorId: auditor.id,
          subjectType: AuditSubjectType.USER,
          subjectId: target.id,
        }),
      ],
      meta: {
        page: 1,
        take: 25,
        itemCount: 1,
        pageCount: 1,
        hasPreviousPage: false,
        hasNextPage: false,
      },
    });
  });

  it('page-paginates a date-filtered user history and retains deletion activity', async () => {
    const auditor = await register('activity-delete-auditor@example.test');
    const target = await register('activity-delete-target@example.test');
    await grant(auditor, 'e2e-activity-delete-auditor', [
      'read_administration_user_activity',
      'delete_users',
    ]);
    await suite.dataSource.getRepository(UserSessionEntity).clear();
    const auth = await signIn('activity-delete-auditor@example.test');
    const audit = app.get(AuditService);
    for (const [event, occurredAt] of [
      [IdentityAuditEvents.MFA_ENABLED, '2026-05-03T00:00:00.000Z'],
      [IdentityAuditEvents.PASSWORD_CHANGED, '2026-05-02T00:00:00.000Z'],
    ] as const)
      await audit.record({
        domain: 'identity',
        event,
        actorType: 'user',
        actorId: target.id,
        subjectType: AuditSubjectType.USER,
        subjectId: target.id,
        source: 'service',
        metadata: {},
        occurredAt: new Date(occurredAt),
      });

    const first = await request(app.getHttpServer())
      .get(
        `${ROOT}/${target.id}/activity?take=1&occurredFrom=2026-05-01T00:00:00.000Z&occurredTo=2026-05-04T00:00:00.000Z`,
      )
      .set(auth)
      .expect(200);
    expect(first.body.data).toHaveLength(1);
    expect(first.body.meta).toEqual({
      page: 1,
      take: 1,
      itemCount: 2,
      pageCount: 2,
      hasPreviousPage: false,
      hasNextPage: true,
    });
    const second = await request(app.getHttpServer())
      .get(
        `${ROOT}/${target.id}/activity?page=2&take=1&occurredFrom=2026-05-01T00:00:00.000Z&occurredTo=2026-05-04T00:00:00.000Z`,
      )
      .set(auth)
      .expect(200);
    expect(second.body.data).toHaveLength(1);
    expect(second.body.data[0].id).not.toBe(first.body.data[0].id);
    expect(second.body.meta).toEqual({
      page: 2,
      take: 1,
      itemCount: 2,
      pageCount: 2,
      hasPreviousPage: true,
      hasNextPage: false,
    });

    await request(app.getHttpServer())
      .post(`${ROOT}/${target.id}/delete`)
      .set(auth)
      .send({
        expected_version: target.administration_version,
        reason_code: 'user_request',
      })
      .expect(204);
    await expect(
      suite.dataSource.getRepository(UserEntity).findOneBy({ id: target.id }),
    ).resolves.toMatchObject({
      metadata: { deleted_at: expect.any(Date) },
      identity: { password: null },
    });
    const retained = await request(app.getHttpServer())
      .get(
        `${ROOT}/${target.id}/activity?event=${IdentityAuditEvents.ADMIN_USER_DELETED}`,
      )
      .set(auth)
      .expect(200);
    expect(retained.body.data).toEqual([
      expect.objectContaining({
        event: IdentityAuditEvents.ADMIN_USER_DELETED,
        subjectId: target.id,
      }),
    ]);
  });
});
