import type { INestApplication } from '@nestjs/common';
import { jest } from '@jest/globals';
import request from 'supertest';

import { RegistrationTokenEntity } from '@/modules/domain/identity/entities/registration-token.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { AuditEventEntity } from '@/modules/domain/audit/entities/audit-event.entity';
import { AuditRepository } from '@/modules/domain/audit/repositories/audit.repository';
import {
  AUDIT_EVENT_MATRIX,
  AuditEventDomain,
} from '@/config/audit-events.config';
import {
  acquireCsrf,
  CapturingEmailService,
  REGISTRATION_ROOT,
  registrationPayload,
  setupAuthenticationSuite,
} from './authentication-e2e.helpers';
import { teardownTestSuite, type TestSuite } from '../../helpers/test-app';

describe('Registration request', () => {
  it('rolls back challenge consumption, user and session when the success audit fails; never leaks cookies', async () => {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const pending = await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send(await registrationPayload(suite.dataSource))
      .expect(201);
    const challengeId = pending.body.challenge_id as string;
    const body = {
      challenge_id: challengeId,
      code: email.verificationCodeFor(challengeId),
    };
    const spy = jest
      .spyOn(app.get(AuditRepository), 'insert')
      .mockRejectedValueOnce(new Error('audit unavailable'));
    const failed = await agent
      .post(`${REGISTRATION_ROOT}/confirm`)
      .set('x-csrf-token', csrf)
      .send(body)
      .expect(500);
    expect(failed.headers['set-cookie']).toBeUndefined();
    expect(await suite.dataSource.getRepository(UserEntity).count()).toBe(0);
    expect(
      await suite.dataSource.getRepository(UserSessionEntity).count(),
    ).toBe(0);
    expect(
      (
        await suite.dataSource
          .getRepository(RegistrationTokenEntity)
          .findOneByOrFail({ id: challengeId })
      ).consumed_at,
    ).toBeNull();
    spy.mockRestore();
    const completed = await agent
      .post(`${REGISTRATION_ROOT}/confirm`)
      .set('x-csrf-token', csrf)
      .send(body)
      .expect(200);
    expect(completed.headers['set-cookie']).toBeDefined();
    expect(completed.headers['cache-control']).toBe('no-store');
    await agent
      .post(`${REGISTRATION_ROOT}/confirm`)
      .set('x-csrf-token', csrf)
      .send(body)
      .expect(401);
  });

  it('rejects idempotency keys on challenge creation instead of caching credentials', async () => {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .set('Idempotency-Key', 'unsafe-secret-replay')
      .send(await registrationPayload(suite.dataSource))
      .expect(400);
    expect(
      await suite.dataSource.getRepository(RegistrationTokenEntity).count(),
    ).toBe(0);
  });
  let app: INestApplication;
  let suite: TestSuite;
  let email: CapturingEmailService;

  beforeAll(async () => {
    ({ suite, email } = await setupAuthenticationSuite());
    app = suite.app;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    email.clear();
    await suite.resetDatabase();
  });

  afterAll(async () => teardownTestSuite(suite));

  it('acquires CSRF protection and persists a normalized pending registration', async () => {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const payload = {
      ...(await registrationPayload(suite.dataSource)),
      email: 'Person@Example.Test',
    };

    const response = await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send(payload)
      .expect(201);

    expect(response.body).toMatchObject({
      message: 'Registration pending. Please verify your email address.',
      email: 'person@example.test',
      challenge_id: expect.any(String),
      method: 'email_otp',
      expires_at: expect.any(String),
    });
    expect(await suite.dataSource.getRepository(UserEntity).count()).toBe(0);

    const pending = await suite.dataSource
      .getRepository(RegistrationTokenEntity)
      .findOneByOrFail({ id: response.body.challenge_id as string });
    expect(pending.email).toBe('person@example.test');
    expect(pending.metadata.email).toBe('person@example.test');
    expect(pending.metadata.password).not.toBe(payload.password);
    expect(pending.consumed_at).toBeNull();
    const [raw] = await suite.dataSource.query<{ expiry: string }[]>(
      'SELECT CAST(expires_at AS CHAR) AS expiry FROM registration_tokens WHERE id = ?',
      [pending.id],
    );
    const expiry = response.body.expires_at as string;

    expect(expiry).toMatch(/Z$/);
    expect(pending.expires_at.getTime()).toBe(
      Date.parse(raw.expiry.replace(' ', 'T') + 'Z'),
    );
    // The database column stores registration expiry to whole seconds.
    expect(
      Math.abs(Date.parse(expiry) - pending.expires_at.getTime()),
    ).toBeLessThan(1000);
    expect(email.messages).toContainEqual(
      expect.objectContaining({
        to: 'person@example.test',
        templateKey: 'registration-verification',
        metadata: expect.objectContaining({ tokenId: pending.id }),
      }),
    );
    expect(email.verificationCodeFor(pending.id)).toMatch(/^\d{6}$/);
  });

  it('replaces a duplicate pending request and resends an existing pending registration', async () => {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const payload = await registrationPayload(suite.dataSource);
    const first = await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send(payload)
      .expect(201);
    const duplicate = await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send(payload)
      .expect(201);

    expect(duplicate.body.challenge_id).not.toBe(first.body.challenge_id);
    const firstToken = await suite.dataSource
      .getRepository(RegistrationTokenEntity)
      .findOneByOrFail({ id: first.body.challenge_id as string });
    expect(firstToken.consumed_at).toBeInstanceOf(Date);

    const resent = await agent
      .post(`${REGISTRATION_ROOT}/resend`)
      .set('x-csrf-token', csrf)
      .send({ email: payload.email.toUpperCase() })
      .expect(200);
    expect(resent.body).toMatchObject({
      email: payload.email.toLowerCase(),
      challenge_id: expect.any(String),
    });
    expect(resent.body.challenge_id).not.toBe(duplicate.body.challenge_id);
    expect(
      email.messages.filter(
        (item) => item.templateKey === 'registration-verification',
      ),
    ).toHaveLength(3);
  });
  it('captures request metadata when registration creates the session', async () => {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const payload = await registrationPayload(suite.dataSource);
    const pending = await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send(payload)
      .expect(201);
    const challengeId = pending.body.challenge_id as string;

    const confirmed = await agent
      .post(`${REGISTRATION_ROOT}/confirm`)
      .set('x-csrf-token', csrf)
      .set('user-agent', 'QuickAPI Registration Browser/1.0')
      .send({
        challenge_id: challengeId,
        code: email.verificationCodeFor(challengeId),
      })
      .expect(200);

    const session = await suite.dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: confirmed.body.user.session.id as string });
    expect(session).toMatchObject({
      device: 'Desktop',
      browser: 'Unknown',
      user_agent: 'QuickAPI Registration Browser/1.0',
    });
    expect(session.ip_address).toEqual(expect.any(String));

    const audits = suite.dataSource.getRepository(AuditEventEntity);
    const issuedSessionId = confirmed.body.user.session.id as string;
    await expect(
      audits.findOneByOrFail({
        event:
          AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY]
            .REGISTRATION_VERIFICATION_SUCCEEDED,
        subject_id: confirmed.body.user.id as string,
      }),
    ).resolves.toMatchObject({
      before: {},
      after: {
        identity: {
          email: payload.email.toLowerCase(),
          password: '[REDACTED]',
        },
        profile: {
          name: {
            first: payload.first_name,
            last: payload.last_name,
            preferred: null,
          },
          personal: { dob: payload.dob, gender: payload.gender_id },
          contact: { phone: null, address: null },
          region: {
            country: payload.country_id,
            timezone: payload.timezone_id,
          },
          media: { avatar: null },
        },
      },
      changes: {
        identity: { before: null, after: { password: '[REDACTED]' } },
      },
      session_id: issuedSessionId,
      route: `${REGISTRATION_ROOT}/confirm`,
    });
    await expect(
      audits.countBy({
        event:
          AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY]
            .REGISTRATION_VERIFICATION_SUCCEEDED,
        subject_id: confirmed.body.user.id as string,
      }),
    ).resolves.toBe(1);
    await expect(
      audits.countBy({
        event: AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY].SIGN_IN_SUCCEEDED,
        subject_id: confirmed.body.user.id as string,
      }),
    ).resolves.toBe(0);
  });

  it.each([
    ['missing required fields', { first_name: undefined }],
    ['invalid field formats', { email: 'not-an-email', password: 'short' }],
    ['unknown fields', { unexpected: true }],
  ])('rejects malformed DTOs: %s', async (_label, override) => {
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    const payload = {
      ...(await registrationPayload(suite.dataSource)),
      ...override,
    };
    await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', csrf)
      .send(payload)
      .expect(422);
    expect(
      await suite.dataSource.getRepository(RegistrationTokenEntity).count(),
    ).toBe(0);
  });

  it('rejects missing and invalid CSRF credentials without changing state', async () => {
    const payload = await registrationPayload(suite.dataSource);
    await request(app.getHttpServer())
      .post(`${REGISTRATION_ROOT}/request`)
      .send(payload)
      .expect(403);
    const agent = request.agent(app.getHttpServer());
    await acquireCsrf(agent);
    await agent
      .post(`${REGISTRATION_ROOT}/request`)
      .set('x-csrf-token', 'invalid')
      .send(payload)
      .expect(403);
    expect(
      await suite.dataSource.getRepository(RegistrationTokenEntity).count(),
    ).toBe(0);
    expect(email.messages).toHaveLength(0);
  });
});
