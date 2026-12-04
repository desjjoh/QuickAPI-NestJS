import { AuditSubjectType } from '@/config/audit-events.config';
import type { INestApplication } from '@nestjs/common';
import { getOptionsToken } from '@nestjs/throttler';
import request from 'supertest';
import { AuditService } from '@/modules/domain/audit/services/audit.service';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { EmailService } from '@/modules/system/email/services/email.service';
import {
  acquireCsrf,
  CapturingEmailService,
  createRegisteredUser,
} from '../authentication/authentication-e2e.helpers';
import {
  setupTestSuite,
  teardownTestSuite,
  TestSuite,
} from '../../helpers/test-app';

const ACTIVITY = '/api/v1/account/activity';

describe('account activity', () => {
  let suite: TestSuite;
  let app: INestApplication;
  let email: CapturingEmailService;

  beforeAll(async () => {
    email = new CapturingEmailService();
    suite = await setupTestSuite((builder) =>
      builder
        .overrideProvider(EmailService)
        .useValue(email)
        .overrideProvider(getOptionsToken())
        .useValue({
          skipIf: () => true,
          throttlers: [{ name: 'default', limit: 1, ttl: 60_000 }],
        }),
    );
    app = suite.app;
  });

  afterEach(async () => {
    email.clear();
    await suite.resetDatabase();
  });
  afterAll(() => teardownTestSuite(suite));

  it('returns only actions initiated by the authenticated user in list and detail', async () => {
    const user = await createRegisteredUser(app, suite, email);
    expect(user.profile.personal.dob).toBe('1990-01-02');
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const signIn = await agent
      .post('/api/v1/authentication/sign-in')
      .set('x-csrf-token', csrf)
      .send({ email: 'person@example.test', password: 'Valid!Pass1' })
      .expect(201);
    const headers = {
      authorization: `Bearer ${signIn.body.access_token as string}`,
      'x-csrf-token': csrf,
    };
    const audit = app.get(AuditService);
    const base = {
      source: 'service' as const,
      domain: 'identity',
      metadata: { administratorNote: 'must not be returned' },
      ipAddress: '192.0.2.1',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0',
    };
    const ownEvent = await audit.record({
      ...base,
      event: 'identity.activity_test.self.first',
      actorType: 'user',
      actorId: user.id,
      subjectType: AuditSubjectType.USER,
      subjectId: 'somebody-else',
      occurredAt: new Date('2026-01-02T00:00:00.000Z'),
    });
    const adminEvent = await audit.record({
      ...base,
      event: ownEvent!.event,
      actorType: 'admin',
      actorId: user.id,
      subjectType: AuditSubjectType.USER,
      subjectId: user.id,
      occurredAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const otherUserEvent = await audit.record({
      ...base,
      event: ownEvent!.event,
      actorType: 'user',
      actorId: 'other-user-id',
      subjectType: AuditSubjectType.USER,
      subjectId: user.id,
    });

    const response = await agent
      .get(
        '/api/v1/account/activity?event=identity.activity_test.self.first&take=1',
      )
      .set(headers)
      .expect(200);

    expect(response.body).toEqual({
      data: [
        {
          id: ownEvent!.id,
          domain: 'identity',
          event: 'identity.activity_test.self.first',
          occurredAt: '2026-01-02T00:00:00.000Z',
          ipAddress: '192.0.2.1',
          browser: 'Chrome',
          os: 'Windows',
          ipLocation: { city: null, regionName: null, regionCode: null },
        },
      ],
      meta: {
        page: 1,
        take: 1,
        itemCount: 1,
        pageCount: 1,
        hasPreviousPage: false,
        hasNextPage: false,
      },
    });

    await agent
      .get(`/api/v1/account/activity?actorId=${user.id}`)
      .set(headers)
      .expect(422);

    const path = `${ACTIVITY}/${ownEvent!.id}`;
    const detail = await agent.get(path).set(headers).expect(200);
    expect(detail.body).toEqual({
      event: 'identity.activity_test.self.first',
      occurredAt: '2026-01-02T00:00:00.000Z',
      ipAddress: '192.0.2.1',
      browser: 'Chrome',
      browserVersion: '126.0.0.0',
      device: 'Desktop',
      os: 'Windows',
      osVersion: '10.0',
      ipLocation: {
        city: null,
        regionName: null,
        regionCode: null,
        countryName: null,
      },
    });

    const missing = await agent
      .get(`${ACTIVITY}/0000000000000000`)
      .set(headers)
      .expect(404);
    for (const event of [adminEvent!, otherUserEvent!]) {
      const denied = await agent
        .get(`${ACTIVITY}/${event.id}`)
        .set(headers)
        .expect(404);
      expect(denied.body.message).toBe(missing.body.message);
    }

    await agent.get(`${ACTIVITY}/invalid`).set(headers).expect(422);
    await agent.get(path).set('x-csrf-token', csrf).expect(401);
    await agent
      .get(path)
      .set('authorization', headers.authorization)
      .expect(403);

    await suite.dataSource
      .createQueryBuilder()
      .relation(UserEntity, 'roles')
      .of(user.id)
      .remove(user.roles!.map((role) => role.id));
    await agent.get(path).set(headers).expect(403);
  });

  it('page-paginates the authenticated account history', async () => {
    const user = await createRegisteredUser(app, suite, email);
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const signIn = await agent
      .post('/api/v1/authentication/sign-in')
      .set('x-csrf-token', csrf)
      .send({ email: 'person@example.test', password: 'Valid!Pass1' })
      .expect(201);
    const headers = {
      authorization: `Bearer ${signIn.body.access_token as string}`,
      'x-csrf-token': csrf,
    };
    const audit = app.get(AuditService);
    for (const [event, day] of [
      ['identity.page_test.page.newer', '03'],
      ['identity.page_test.page.older', '02'],
    ])
      await audit.record({
        event,
        actorType: 'user',
        actorId: user.id,
        subjectType: AuditSubjectType.USER,
        subjectId: user.id,
        source: 'service',
        domain: 'identity',
        metadata: {},
        occurredAt: new Date(`2026-01-${day}T00:00:00.000Z`),
      });

    await agent
      .get(ACTIVITY)
      .query({ occurredFrom: '2026-01-01T00:00:00' })
      .set(headers)
      .expect(422);
    await agent
      .get(ACTIVITY)
      .query({ occurredTo: '2026-01-04' })
      .set(headers)
      .expect(422);

    const first = await agent
      .get(ACTIVITY)
      .query({
        domain: 'identity',
        occurredFrom: '2025-12-31T19:00:00-05:00',
        occurredTo: '2026-01-04T05:30:00+05:30',
        take: 1,
      })
      .set(headers)
      .expect(200);
    expect(first.body.data[0].event).toBe('identity.page_test.page.newer');
    expect(first.body.meta).toEqual({
      page: 1,
      take: 1,
      itemCount: 2,
      pageCount: 2,
      hasPreviousPage: false,
      hasNextPage: true,
    });
    const second = await agent
      .get(
        '/api/v1/account/activity?domain=identity&occurredFrom=2026-01-01T00:00:00.000Z&occurredTo=2026-01-04T00:00:00.000Z&take=1&page=2',
      )
      .set(headers)
      .expect(200);
    expect(
      second.body.data.map((item: { event: string }) => item.event),
    ).toEqual(['identity.page_test.page.older']);
    expect(second.body.meta).toEqual({
      page: 2,
      take: 1,
      itemCount: 2,
      pageCount: 2,
      hasPreviousPage: true,
      hasNextPage: false,
    });
  });
});
