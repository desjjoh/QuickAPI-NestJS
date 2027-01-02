import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { jest } from '@jest/globals';
import request from 'supertest';

import { env } from '@/config/environment.config';
import {
  getCsrfCookieName,
  getRefreshCookieName,
} from '@/config/cookie.config';
import { ACCOUNT_STATUS_KEYS } from '@/config/statuses.config';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { UserEntity } from '@/modules/domain/identity/entities/user.entity';
import { AccountStatusEntity } from '@/modules/domain/identity/entities/accountstatus.entity';
import { IpLocationService } from '@/modules/system/geolocation/services/ip-location.service';
import { TokenService } from '@/modules/system/tokens/services/token.service';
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
  requestRegistration,
  setupAuthenticationSuite,
} from './authentication-e2e.helpers';
import { teardownTestSuite, type TestSuite } from '../../helpers/test-app';

const AUTH_ROOT = '/api/v1/authentication';
const SESSIONS_ROOT = '/api/v1/account/sessions';
const PASSWORD = 'Valid!Pass1';
const CSRF_COOKIE = getCsrfCookieName();
const REFRESH_COOKIE = getRefreshCookieName();

type Agent = ReturnType<typeof request.agent>;

function cookies(response: request.Response): string[] {
  const value = response.headers['set-cookie'];
  return typeof value === 'string' ? [value] : (value ?? []);
}

function cookieValue(response: request.Response, name: string): string {
  const cookie = cookies(response).find((value) =>
    value.startsWith(`${name}=`),
  );
  if (!cookie) throw new Error(`Response did not set ${name}.`);
  return cookie.slice(name.length + 1).split(';', 1)[0];
}

describe('Authentication and session lifecycle', () => {
  it('sets an HttpOnly CSRF cookie and returns only the derived token and timestamps', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/security/csrf')
      .expect(200);
    const cookie = cookies(response).find((value) =>
      value.startsWith(`${CSRF_COOKIE}=`),
    );

    expect(cookie).toMatch(/;\s*HttpOnly(?:;|$)/i);
    expect(response.body).toEqual({
      token: expect.any(String),
      iat: expect.any(Number),
      exp: expect.any(Number),
    });
    expect(response.body.token).not.toBe(cookieValue(response, CSRF_COOKIE));
  });

  it('allows only one concurrent rotation of the same refresh credential', async () => {
    await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent);
    const oldRefresh = cookieValue(signedIn.response, REFRESH_COOKIE);
    const csrfResponse = await request(app.getHttpServer())
      .get('/api/v1/security/csrf')
      .expect(200);
    const refresh = () =>
      request(app.getHttpServer())
        .post(`${AUTH_ROOT}/refresh`)
        .set('x-csrf-token', csrfResponse.body.token as string)
        .set(
          'cookie',
          `${CSRF_COOKIE}=${cookieValue(csrfResponse, CSRF_COOKIE)}; ${REFRESH_COOKIE}=${oldRefresh}`,
        )
        .send({});
    const responses = await Promise.all([refresh(), refresh()]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      201, 401,
    ]);
    const winner = responses.find((response) => response.status === 201)!;
    const loser = responses.find((response) => response.status === 401)!;
    expect(cookies(loser)).toEqual([]);
    const session = await suite.dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({
        id: signedIn.response.body.user.session.id as string,
      });
    expect(session.token_version).toBe(2);
    expect(session.refresh).toBe(
      app.get(TokenService).hashToken(cookieValue(winner, REFRESH_COOKIE)),
    );
    await refresh().expect(401);
  });

  it('rolls back sign-out and cookie clearing when its success audit fails', async () => {
    const user = await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent);
    const sessionId = signedIn.response.body.user.session.id as string;
    const before = await suite.dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: sessionId });
    const signOut = () =>
      agent
        .post(`${AUTH_ROOT}/sign-out`)
        .set('authorization', `Bearer ${signedIn.access}`)
        .set('x-csrf-token', signedIn.csrf)
        .send({});
    const audit = jest
      .spyOn(app.get(AuditRepository), 'insert')
      .mockRejectedValueOnce(new Error('audit unavailable'));
    const failed = await signOut().expect(500);
    expect(cookies(failed)).toEqual([]);
    expect(
      await suite.dataSource
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: sessionId }),
    ).toMatchObject({ active: true, refresh: before.refresh });
    const events = suite.dataSource.getRepository(AuditEventEntity);
    const where = {
      event: AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY].SIGN_OUT_COMPLETED,
      subject_id: user.id,
    };
    expect(await events.countBy(where)).toBe(0);
    audit.mockRestore();
    await signOut().expect(201);
    expect(await events.countBy(where)).toBe(1);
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

  async function createUser(): Promise<UserEntity> {
    const pending = await requestRegistration(app, suite.dataSource);
    const challengeId = pending.response.body.challenge_id as string;
    await pending.agent
      .post(`${REGISTRATION_ROOT}/confirm`)
      .set('x-csrf-token', pending.csrf)
      .send({
        challenge_id: challengeId,
        code: email.verificationCodeFor(challengeId),
      })
      .expect(200);

    // Registration token issuance is covered separately. Start these tests with
    // no live sessions, so every row observed below belongs to an explicit sign-in.
    await suite.dataSource.getRepository(UserSessionEntity).clear();
    return suite.dataSource.getRepository(UserEntity).findOneOrFail({
      where: { identity: { email: 'person@example.test' } },
    });
  }

  async function signIn(agent: Agent, emailAddress = 'person@example.test') {
    const csrf = await acquireCsrf(agent);
    const response = await agent
      .post(`${AUTH_ROOT}/sign-in`)
      .set('x-csrf-token', csrf)
      .set('user-agent', 'QuickAPI E2E Browser/1.0')
      .send({ email: emailAddress, password: PASSWORD })
      .expect(201);
    return { csrf, response, access: response.body.access_token as string };
  }

  it('signs in with normalized credentials and protects account endpoints with the issued access token', async () => {
    const user = await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent, 'PERSON@EXAMPLE.TEST');

    expect(signedIn.response.body).toMatchObject({
      access_token: expect.any(String),
      user: expect.objectContaining({
        identity: expect.objectContaining({ email: 'person@example.test' }),
      }),
    });
    const issuedSessionId = signedIn.response.body.user.session.id as string;
    await expect(
      suite.dataSource.getRepository(AuditEventEntity).findOneByOrFail({
        event: AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY].SIGN_IN_SUCCEEDED,
        subject_id: user.id,
      }),
    ).resolves.toMatchObject({
      session_id: issuedSessionId,
      route: `${AUTH_ROOT}/sign-in`,
    });
    const refreshCookie = cookies(signedIn.response).find((value) =>
      value.startsWith(`${REFRESH_COOKIE}=`),
    );
    expect(refreshCookie).toEqual(expect.stringContaining('HttpOnly'));
    expect(refreshCookie).toEqual(expect.stringContaining('Path=/'));
    expect(refreshCookie).toEqual(
      expect.stringMatching(/SameSite=(Lax|Strict|None)/),
    );
    expect(refreshCookie).toEqual(expect.stringMatching(/Max-Age=\d+/));
    expect(refreshCookie).not.toEqual(expect.stringContaining('Secure'));

    const sessions = await agent
      .get(SESSIONS_ROOT)
      .set('authorization', `Bearer ${signedIn.access}`)
      .set('x-csrf-token', signedIn.csrf)
      .expect(200);
    expect(sessions.body).toEqual([
      expect.objectContaining({ id: signedIn.response.body.user.session.id }),
    ]);
    const row = await suite.dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({
        id: signedIn.response.body.user.session.id as string,
      });
    expect(row).toMatchObject({
      active: true,
      user_agent: 'QuickAPI E2E Browser/1.0',
    });
    expect(row.refresh).toMatch(/^[a-f0-9]{64}$/);
    expect(
      await suite.dataSource.getRepository(UserSessionEntity).countBy({
        id: row.id,
        user: { id: user.id },
      }),
    ).toBe(1);
  });

  it.each([
    ['wrong password', 'person@example.test', 'Wrong!Pass1', 401],
    ['unknown user', 'unknown@example.test', PASSWORD, 401],
  ])(
    'rejects %s without creating a session',
    async (_case, address, password, status) => {
      await createUser();
      const agent = request.agent(app.getHttpServer());
      const csrf = await acquireCsrf(agent);
      await agent
        .post(`${AUTH_ROOT}/sign-in`)
        .set('x-csrf-token', csrf)
        .send({ email: address, password })
        .expect(status);
      expect(
        await suite.dataSource.getRepository(UserSessionEntity).count(),
      ).toBe(0);
    },
  );

  it('rejects an inactive account without creating a session', async () => {
    const user = await createUser();
    const inactive = await suite.dataSource
      .getRepository(AccountStatusEntity)
      .findOneOrFail({ where: { key: ACCOUNT_STATUS_KEYS.DISABLED } });
    await suite.dataSource
      .createQueryBuilder()
      .relation(UserEntity, 'status')
      .of(user.id)
      .set(inactive.id);
    const agent = request.agent(app.getHttpServer());
    const csrf = await acquireCsrf(agent);
    await agent
      .post(`${AUTH_ROOT}/sign-in`)
      .set('x-csrf-token', csrf)
      .send({ email: 'person@example.test', password: PASSWORD })
      .expect(403);
    expect(
      await suite.dataSource.getRepository(UserSessionEntity).count(),
    ).toBe(0);
  });

  it('resolves session location from an IP saved after sign-in', async () => {
    await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent);
    const sessionId = signedIn.response.body.user.session.id as string;
    expect(signedIn.response.body.user.session).toMatchObject({
      city: null,
      regionCode: null,
    });

    const repository = suite.dataSource.getRepository(UserSessionEntity);
    const ipAddress = '8.8.8.8';
    await repository.update(sessionId, { ip_address: ipAddress });
    const location = {
      city: 'Ottawa',
      regionCode: 'ON',
      regionName: 'Ontario',
      countryCode: 'CA',
      countryName: 'Canada',
    };
    const resolvedAt = new Date('2026-12-02T12:00:00.000Z');
    const resolveIp = jest
      .spyOn(app.get(IpLocationService), 'resolveIp')
      .mockResolvedValue({
        ...location,
        ip: ipAddress,
        source: 'maxmind',
        resolvedAt,
      });

    const refreshed = await agent
      .post(`${AUTH_ROOT}/refresh`)
      .set('x-csrf-token', signedIn.csrf)
      .send({})
      .expect(201);
    const sessions = await agent
      .get(SESSIONS_ROOT)
      .set('authorization', 'Bearer ' + refreshed.body.access_token)
      .set('x-csrf-token', signedIn.csrf)
      .expect(200);
    const expected = {
      id: sessionId,
      ipAddress,
      ...location,
      locationSource: 'maxmind',
      locationResolvedAt: resolvedAt.toISOString(),
    };
    expect(refreshed.body.user.session).toMatchObject(expected);
    expect(sessions.body).toEqual([expect.objectContaining(expected)]);
    expect(resolveIp.mock.calls).toEqual([[ipAddress], [ipAddress]]);
    await expect(
      repository.findOneByOrFail({ id: sessionId }),
    ).resolves.toMatchObject({
      ip_address: ipAddress,
    });
  });

  it('refreshes through HttpOnly cookie + CSRF, rotates it, and rejects the previous token', async () => {
    await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent);
    const oldRefresh = cookieValue(signedIn.response, REFRESH_COOKIE);
    const sessionId = signedIn.response.body.user.session.id as string;

    const refreshed = await agent
      .post(`${AUTH_ROOT}/refresh`)
      .set('x-csrf-token', signedIn.csrf)
      .send({})
      .expect(201);
    const newRefresh = cookieValue(refreshed, REFRESH_COOKIE);
    expect(newRefresh).not.toBe(oldRefresh);
    expect(cookies(refreshed).join(';')).toContain('HttpOnly');
    const row = await suite.dataSource
      .getRepository(UserSessionEntity)
      .findOneByOrFail({ id: sessionId });
    expect(row.token_version).toBe(2);
    expect(row.refresh).toBe(suite.app.get(TokenService).hashToken(newRefresh));

    const csrfResponse = await request(app.getHttpServer())
      .get('/api/v1/security/csrf')
      .expect(200);
    await request(app.getHttpServer())
      .post(`${AUTH_ROOT}/refresh`)
      .set('x-csrf-token', csrfResponse.body.token as string)
      .set(
        'cookie',
        `${CSRF_COOKIE}=${cookieValue(csrfResponse, CSRF_COOKIE)}; ${REFRESH_COOKIE}=${oldRefresh}`,
      )
      .send({})
      .expect(401);
  });

  it('signs out, clears the cookie, persists revocation, and rejects the revoked session', async () => {
    await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent);
    const refresh = cookieValue(signedIn.response, REFRESH_COOKIE);
    const sessionId = signedIn.response.body.user.session.id as string;
    const response = await agent
      .post(`${AUTH_ROOT}/sign-out`)
      .set('x-csrf-token', signedIn.csrf)
      .send({})
      .expect(201);
    expect(
      cookies(response).find((value) => value.startsWith(`${REFRESH_COOKIE}=`)),
    ).toEqual(
      expect.stringMatching(
        new RegExp(
          `${REFRESH_COOKIE}=;.*(?:Max-Age=0|Expires=Thu, 01 Jan 1970)`,
        ),
      ),
    );
    expect(
      await suite.dataSource
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: sessionId }),
    ).toMatchObject({ active: false, refresh: null });
    const signOut = await suite.dataSource
      .getRepository(AuditEventEntity)
      .findOneByOrFail({
        event: AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY].SIGN_OUT_COMPLETED,
        resource_id: sessionId,
      });
    expect(signOut).toMatchObject({
      before: { active: true, refresh: '[REDACTED]' },
      after: { active: false, refresh: '[REDACTED]' },
      changes: { active: { before: true, after: false } },
    });
    expect(JSON.stringify(signOut)).not.toContain(refresh);
    const attackerCsrf = await request(app.getHttpServer())
      .get('/api/v1/security/csrf')
      .expect(200);
    await request(app.getHttpServer())
      .post(`${AUTH_ROOT}/refresh`)
      .set('x-csrf-token', attackerCsrf.body.token as string)
      .set(
        'cookie',
        `${CSRF_COOKIE}=${cookieValue(attackerCsrf, CSRF_COOKIE)}; ${REFRESH_COOKIE}=${refresh}`,
      )
      .send({})
      .expect(401);
  });

  it('lists sessions and revokes one other session without revoking the current session', async () => {
    await createUser();
    const first = await signIn(request.agent(app.getHttpServer()));
    const secondAgent = request.agent(app.getHttpServer());
    const second = await signIn(secondAgent);
    const firstId = first.response.body.user.session.id as string;
    const secondId = second.response.body.user.session.id as string;
    const listed = await secondAgent
      .get(SESSIONS_ROOT)
      .set('authorization', `Bearer ${second.access}`)
      .set('x-csrf-token', second.csrf)
      .expect(200);
    expect(listed.body.map((item: { id: string }) => item.id).sort()).toEqual(
      [firstId, secondId].sort(),
    );
    const revoked = await secondAgent
      .delete(`${SESSIONS_ROOT}/${firstId}`)
      .set('authorization', `Bearer ${second.access}`)
      .set('x-csrf-token', second.csrf)
      .expect(200);
    expect(
      cookies(revoked).some((value) => value.startsWith(`${REFRESH_COOKIE}=;`)),
    ).toBe(false);
    expect(
      await suite.dataSource
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: firstId }),
    ).toMatchObject({ active: false, refresh: null });
    expect(
      await suite.dataSource
        .getRepository(UserSessionEntity)
        .findOneByOrFail({ id: secondId }),
    ).toMatchObject({ active: true });
    await expect(
      suite.dataSource.getRepository(AuditEventEntity).findOneByOrFail({
        event: AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY].SESSION_REVOKED,
        resource_id: firstId,
      }),
    ).resolves.toMatchObject({
      resource_type: 'identity.session',
      resource_id: firstId,
      before: { active: true, refresh: '[REDACTED]' },
      after: { active: false, refresh: '[REDACTED]' },
      changes: { active: { before: true, after: false } },
      session_id: secondId,
    });
  });

  it('revokes all sessions including the current session and clears its cookie', async () => {
    await createUser();
    await signIn(request.agent(app.getHttpServer()));
    const currentAgent = request.agent(app.getHttpServer());
    const current = await signIn(currentAgent);
    const response = await currentAgent
      .delete(SESSIONS_ROOT)
      .set('authorization', `Bearer ${current.access}`)
      .set('x-csrf-token', current.csrf)
      .expect(200);
    expect(
      cookies(response).find((value) => value.startsWith(`${REFRESH_COOKIE}=`)),
    ).toEqual(
      expect.stringMatching(
        new RegExp(
          `${REFRESH_COOKIE}=;.*(?:Max-Age=0|Expires=Thu, 01 Jan 1970)`,
        ),
      ),
    );
    const rows = await suite.dataSource.getRepository(UserSessionEntity).find();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => !row.active && row.refresh === null)).toBe(true);
    const ids = rows.map((row) => row.id).sort();
    const revoked = await suite.dataSource
      .getRepository(AuditEventEntity)
      .findOneByOrFail({
        event:
          AUDIT_EVENT_MATRIX[AuditEventDomain.IDENTITY].ALL_SESSIONS_REVOKED,
      });
    expect(revoked).toMatchObject({
      before: { sessions: ids },
      after: { sessions: [] },
      changes: { sessions: { removed_ids: ids, added_ids: [] } },
    });
    await currentAgent
      .post(`${AUTH_ROOT}/refresh`)
      .set('x-csrf-token', current.csrf)
      .send({})
      .expect(401);
  });

  it('rejects missing, malformed, expired, and cryptographically invalid access tokens', async () => {
    const user = await createUser();
    const agent = request.agent(app.getHttpServer());
    const signedIn = await signIn(agent);
    const session = signedIn.response.body.user.session;
    const jwt = app.get(JwtService);
    const expired = await jwt.signAsync(
      { sub: user.id, email: user.identity.email, sid: session.id, version: 1 },
      { secret: env.JWT_SECRET_KEY, expiresIn: -1 },
    );
    const invalid = await jwt.signAsync(
      { sub: user.id, email: user.identity.email, sid: session.id, version: 1 },
      { secret: `${env.JWT_SECRET_KEY}-invalid`, expiresIn: '5m' },
    );
    for (const token of [undefined, 'not-a-jwt', expired, invalid]) {
      const call = agent.get(SESSIONS_ROOT).set('x-csrf-token', signedIn.csrf);
      if (token) call.set('authorization', `Bearer ${token}`);
      await call.expect(401);
    }
  });

  it('rejects missing, malformed, expired, and cryptographically invalid refresh cookies', async () => {
    const user = await createUser();
    const signedIn = await signIn(request.agent(app.getHttpServer()));
    const session = signedIn.response.body.user.session;
    const jwt = app.get(JwtService);
    const candidates = [
      undefined,
      'not-a-jwt',
      await jwt.signAsync(
        {
          sub: user.id,
          email: user.identity.email,
          sid: session.id,
          version: 1,
        },
        { secret: env.REFRESH_SECRET_KEY, expiresIn: -1 },
      ),
      await jwt.signAsync(
        {
          sub: user.id,
          email: user.identity.email,
          sid: session.id,
          version: 1,
        },
        { secret: `${env.REFRESH_SECRET_KEY}-invalid`, expiresIn: '5m' },
      ),
    ];
    for (const candidate of candidates) {
      const csrf = await request(app.getHttpServer())
        .get('/api/v1/security/csrf')
        .expect(200);
      const cookie = `${CSRF_COOKIE}=${cookieValue(csrf, CSRF_COOKIE)}${
        candidate ? `; ${REFRESH_COOKIE}=${candidate}` : ''
      }`;
      await request(app.getHttpServer())
        .post(`${AUTH_ROOT}/refresh`)
        .set('x-csrf-token', csrf.body.token as string)
        .set('cookie', cookie)
        .send({})
        .expect(401);
    }
  });
});
