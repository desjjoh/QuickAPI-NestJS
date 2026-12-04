import { repositoryFixture } from '@/../test/helpers/repository.fixture';
import { SessionRepository } from '@/modules/domain/identity/repositories/session.repository';
jest.mock('nanoid', () => ({ customAlphabet: () => () => 'test-id' }));
jest.mock('@/modules/domain/identity/models/jwt.model', () => ({
  JWTDto: class {
    public constructor(values: Record<string, unknown>) {
      Object.assign(this, values);
    }
  },
}));

import { NotFoundException } from '@nestjs/common';

import {
  getRefreshCookieName,
  getRefreshCookieOptions,
} from '@/config/cookie.config';
import { UserSessionEntity } from '@/modules/domain/identity/entities/session.entity';
import { RefreshService } from '@/modules/domain/identity/services/refresh.service';

describe('RefreshService', () => {
  it.each([null, { refresh: 'new-hash', active: true }])(
    'rejects a refresh snapshot rotated or revoked by another request',
    async (current) => {
      const lockedManager = {
        ...manager,
        queryRunner: { isTransactionActive: true },
      };
      manager.findOne
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce(current);
      await expect(
        service.issueTokens(
          user as never,
          res as never,
          { ...session, refresh: 'old-hash' } as never,
          undefined,
          lockedManager as never,
        ),
      ).rejects.toThrow(
        'Session credentials have already rotated or been revoked.',
      );
      expect(manager.findOne).toHaveBeenCalledWith(UserSessionEntity, {
        where: { id: 's1', user: { id: 'u1' }, active: true },
        lock: { mode: 'pessimistic_write' },
      });
      expect(tokenSvc.createTokenPair).not.toHaveBeenCalled();
      expect(res.cookie).not.toHaveBeenCalled();
    },
  );
  const user = { id: 'u1', identity: { email: 'user@test.dev' } };
  const session = {
    id: 's1',
    ip_address: null,
    user,
    token_version: 0,
    active: true,
    refresh: null,
  };
  const tokenSvc = {
    createTokenPair: jest.fn(),
    hashToken: jest.fn(),
    decode: jest.fn(),
  };
  const manager = {
    save: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    find: jest.fn(),
    findOne: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const sessionRepo = {
    manager,
    findByUser: jest.fn(),
    findActiveByUser: jest.fn(),
  };
  const requestContext = { get: jest.fn() };
  const ipLocation = { resolveIp: jest.fn() };
  const res = { cookie: jest.fn(), clearCookie: jest.fn() };

  let service: RefreshService;

  const expectIssuedFromSession = (sessionId: string, version: number) => {
    expect(manager.save).toHaveBeenNthCalledWith(
      manager.save.mock.calls.length - 1,
      UserSessionEntity,
      expect.objectContaining({
        id: sessionId,
        token_version: version,
      }),
    );
    expect(tokenSvc.createTokenPair).toHaveBeenCalledWith({
      sub: 'u1',
      email: 'user@test.dev',
      version,
      sid: sessionId,
    });
    expect(tokenSvc.hashToken).toHaveBeenCalledWith('refresh-plain');
    expect(manager.save).toHaveBeenLastCalledWith(
      UserSessionEntity,
      expect.objectContaining({
        id: sessionId,
        token_version: version,
        refresh: 'refresh-hash',
      }),
    );
    expect(res.cookie).toHaveBeenCalledWith(
      getRefreshCookieName(),
      'refresh-plain',
      getRefreshCookieOptions(),
    );
  };

  beforeEach(() => {
    jest.clearAllMocks();
    requestContext.get.mockReturnValue(undefined);
    manager.create.mockImplementation((_type, value) => value);
    manager.save.mockImplementation(async (_type, value) => ({
      id: value.id ?? 'new-session',
      ...value,
    }));
    tokenSvc.createTokenPair.mockResolvedValue({
      access_token: 'access',
      refresh_token: 'refresh-plain',
    });
    tokenSvc.hashToken.mockReturnValue('refresh-hash');
    tokenSvc.decode.mockImplementation((token) =>
      token === 'access' ? { iat: 1, exp: 2 } : { exp: 3 },
    );
    service = new RefreshService(
      tokenSvc as never,
      repositoryFixture(
        sessionRepo,
        SessionRepository,
        UserSessionEntity,
      ) as never,
      requestContext as never,
      ipLocation as never,
    );
  });

  it('rotates an explicitly supplied session in preference to the request session', async () => {
    const suppliedSession = { ...session, id: 'supplied', token_version: 4 };
    requestContext.get.mockReturnValue({
      user: { sessionEntity: { ...session, id: 'context' } },
    });

    const result = await service.issueTokens(
      user as never,
      res as never,
      suppliedSession as never,
    );

    expect(manager.create).not.toHaveBeenCalled();
    expectIssuedFromSession('supplied', 5);
    expect(result).toEqual(
      expect.objectContaining({
        access_token: 'access',
        iat: 1,
        exp: 2,
        refresh: 3,
        session: expect.objectContaining({
          id: 'supplied',
          ipAddress: null,
        }),
      }),
    );
  });

  it('rotates the session obtained from RequestContext', async () => {
    requestContext.get.mockReturnValue('s1');
    sessionRepo.findByUser.mockResolvedValue(session);

    await service.issueTokens(user as never, res as never);

    expect(manager.create).not.toHaveBeenCalled();
    expectIssuedFromSession('s1', 1);
  });

  it('creates a session when neither an explicit nor contextual session exists', async () => {
    const result = await service.issueTokens(user as never, res as never);

    expect(manager.create).toHaveBeenCalledWith(UserSessionEntity, {
      user,
      token_version: 0,
      active: true,
      refresh: null,
    });
    expect(ipLocation.resolveIp).not.toHaveBeenCalled();
    expectIssuedFromSession('new-session', 1);
    expect(result.access_token).toBe('access');
  });

  it('creates a session without request metadata or a location lookup when the request is missing', async () => {
    await service.issueTokens(user as never, res as never);

    expect(requestContext.get).toHaveBeenCalledWith('sessionId');
    expect(ipLocation.resolveIp).not.toHaveBeenCalled();
    expect(manager.create).toHaveBeenCalledWith(UserSessionEntity, {
      user,
      refresh: null,
      token_version: 0,
      active: true,
    });
  });

  it('saves request metadata and the IP only when no location is resolved', async () => {
    const req = {
      ip: '203.0.113.10',
      socket: {},
      get: jest.fn(
        (header: string) =>
          ({
            'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0',
            'accept-language': 'en-CA,en;q=0.9',
            origin: 'https://app.test.dev',
          })[header],
      ),
    };

    ipLocation.resolveIp.mockResolvedValue(null);

    const result = await service.issueTokens(
      user as never,
      res as never,
      undefined,
      req as never,
    );

    expect(ipLocation.resolveIp).toHaveBeenCalledWith('203.0.113.10');
    expect(manager.create).toHaveBeenCalledWith(
      UserSessionEntity,
      expect.objectContaining({
        browser: 'Chrome',
        browser_version: '126.0',
        device: 'Desktop',
        os: 'Linux',
        os_version: null,
        ip_address: '203.0.113.10',
        user_agent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0',
        origin: 'https://app.test.dev',
      }),
    );
    expect(manager.create.mock.calls[0][1]).not.toHaveProperty('location');
    expect(result).toMatchObject({ session: { city: null, regionCode: null } });
  });

  it('adds the resolved location to the DTO without writing it to the session', async () => {
    const ip = '8.8.8.8';
    const req = { ip, socket: {}, get: jest.fn() };
    const resolvedAt = new Date('2026-07-27T12:00:00.000Z');
    const location = {
      countryCode: 'US',
      countryName: 'United States',
      regionCode: 'CA',
      regionName: 'California',
      city: 'Mountain View',
    };
    ipLocation.resolveIp.mockResolvedValue({
      ...location,
      ip,
      source: 'maxmind',
      resolvedAt,
    });

    const result = await service.issueTokens(
      user as never,
      res as never,
      undefined,
      req as never,
    );

    expect(ipLocation.resolveIp).toHaveBeenCalledTimes(1);
    expect(ipLocation.resolveIp).toHaveBeenCalledWith(ip);
    expect(manager.create.mock.calls[0][1]).not.toHaveProperty('location');
    expect(manager.save).toHaveBeenLastCalledWith(
      UserSessionEntity,
      expect.objectContaining({ ip_address: ip }),
    );
    expect(result).toMatchObject({
      session: {
        ...location,
        ipAddress: ip,
        locationSource: 'maxmind',
        locationResolvedAt: resolvedAt.toISOString(),
      },
    });
  });

  it('revokes a session and clears its refresh cookie', async () => {
    await service.revokeTokens(session as never, res as never);
    expect(manager.update).toHaveBeenCalledWith(UserSessionEntity, 's1', {
      active: false,
      refresh: null,
    });
    expect(res.clearCookie).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Object),
    );
  });

  it('revokes sessions and increments active session token versions', async () => {
    const query = {
      update: jest.fn(),
      set: jest.fn(),
      where: jest.fn(),
      execute: jest.fn(),
    };
    query.update.mockReturnValue(query);
    query.set.mockReturnValue(query);
    query.where.mockReturnValue(query);
    query.execute.mockResolvedValue({ affected: 1 });
    manager.createQueryBuilder.mockReturnValue(query);
    await service.revokeSession(session as never);
    await service.revokeAllSessions('u1', res as never);
    expect(res.clearCookie).toHaveBeenCalled();
    await service.revokeOtherSessions('u1', 's1');
    expect(query.where).toHaveBeenCalledWith(
      expect.stringContaining('id != :currentSessionId'),
      { userId: 'u1', currentSessionId: 's1' },
    );
    await service.incrementTokenVersion('u1');
    const tokenVersionUpdate = query.set.mock.calls.at(-1)?.[0];
    expect(tokenVersionUpdate.token_version()).toBe('`token_version` + 1');
    expect(query.where).toHaveBeenLastCalledWith(
      'userId = :userId AND active = true',
      { userId: 'u1' },
    );
  });

  it('lists only active, non-revoked, non-expired refresh sessions', async () => {
    sessionRepo.findActiveByUser.mockResolvedValue([session]);
    await expect(service.findSessions('u1')).resolves.toEqual([session]);
    expect(sessionRepo.findActiveByUser).toHaveBeenCalledWith(
      manager,
      'u1',
      expect.any(Date),
    );
  });

  it('revokes an owned session by id and rejects missing or foreign sessions', async () => {
    sessionRepo.findByUser
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(null);
    await service.revokeSessionById('u1', 's1');
    expect(manager.update).toHaveBeenCalled();
    await expect(
      service.revokeSessionById('u1', 'foreign'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
