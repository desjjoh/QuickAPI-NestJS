jest.mock('nanoid', () => ({ customAlphabet: () => () => 'test-id' }));

import type { Response } from 'express';
import type { RefreshService } from '@/modules/domain/identity/services/refresh.service';
import { SessionDto } from '@/modules/domain/identity/models/user.model';
import {
  sessionFixture,
  userFixture,
} from '@/../test/helpers/identity.fixtures';
import { SessionsApiService } from '@/modules/api/v1/account/services/sessions.service';

describe('SessionsApiService', () => {
  const user = userFixture();
  const current = sessionFixture();
  const res = { clearCookie: jest.fn() } as unknown as Response;
  const setup = () => {
    const refreshSvc = {
      findSessions: jest.fn().mockResolvedValue([current]),
      toSessionDto: jest.fn(async (session) => new SessionDto(session, null)),
      sessionForAudit: jest.fn().mockImplementation(async (_userId, id) =>
        sessionFixture({
          id,
          user,
          active: refreshSvc.sessionForAudit.mock.calls.length % 2 === 1,
        }),
      ),
      revokeTokens: jest.fn(),
      revokeSessionById: jest.fn(),
      revokeAllSessions: jest.fn(),
      findSessionById: jest
        .fn()
        .mockResolvedValue(sessionFixture({ id: 'other-session', user })),
    };
    const record = jest.fn().mockResolvedValue({});
    const auditSvc = { capture: jest.fn(() => ({ record })), record };
    return {
      service: new SessionsApiService(
        refreshSvc as unknown as RefreshService,
        auditSvc as never,
      ),
      refreshSvc,
      auditSvc,
    };
  };

  it('lists sessions as returned DTOs', async () => {
    const { service, refreshSvc } = setup();
    const result = await service.findAll(user);
    expect(result).toHaveLength(1);
    expect(result[0]).toBeInstanceOf(SessionDto);
    expect(result[0]).toEqual(
      expect.objectContaining({
        id: current.id,
        browser: 'Firefox',
        countryCode: null,
      }),
    );
    expect(refreshSvc.findSessions).toHaveBeenCalledWith(user.id);
    expect(refreshSvc.toSessionDto).toHaveBeenCalledWith(current);
  });

  it('protects current-session semantics by revoking its tokens and cookies', async () => {
    const { service, refreshSvc, auditSvc } = setup();
    await service.revoke(user, current, current.id, res);
    expect(refreshSvc.revokeTokens).toHaveBeenCalledWith(
      expect.objectContaining({ id: current.id, active: true }),
      res,
    );
    expect(refreshSvc.revokeSessionById).not.toHaveBeenCalled();
    expect(auditSvc.capture).toHaveBeenCalledWith(
      expect.objectContaining({ active: true }),
    );
    expect(auditSvc.record).toHaveBeenCalledWith(
      expect.objectContaining({ active: false }),
      expect.objectContaining({
        event: 'identity.session.revoked',
        domain: 'identity',
        actorType: 'user',
        actorId: user.id,
        subjectType: 'user',
        subjectId: user.id,
        resourceType: 'identity.session',
        resourceId: current.id,
        sessionId: current.id,
        source: 'http',
        metadata: {},
      }),
    );
  });

  it('revokes an individual non-current session for the owning user', async () => {
    const { service, refreshSvc, auditSvc } = setup();
    await service.revoke(user, current, 'other-session', res);
    expect(refreshSvc.revokeSessionById).toHaveBeenCalledWith(
      user.id,
      'other-session',
    );
    expect(refreshSvc.sessionForAudit).toHaveBeenCalledWith(
      user.id,
      'other-session',
    );
    expect(refreshSvc.revokeTokens).not.toHaveBeenCalled();
    expect(auditSvc.capture).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'other-session', active: true }),
    );
    expect(auditSvc.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'other-session', active: false }),
      expect.objectContaining({
        event: 'identity.session.revoked',
        resourceType: 'identity.session',
        resourceId: 'other-session',
        sessionId: current.id,
      }),
    );
  });

  it('revokes all sessions and delegates cookie cleanup', async () => {
    const { service, refreshSvc, auditSvc } = setup();
    refreshSvc.findSessions
      .mockResolvedValueOnce([current])
      .mockResolvedValueOnce([]);
    await service.revokeAll(user, res);
    expect(refreshSvc.revokeAllSessions).toHaveBeenCalledWith(user.id, res);
    expect(auditSvc.capture).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id, sessions: [current] }),
    );
    expect(auditSvc.record).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id, sessions: [] }),
      {
        event: 'identity.session.all_revoked',
        domain: 'identity',
        actorType: 'user',
        actorId: user.id,
        subjectType: 'user',
        subjectId: user.id,
        resourceType: 'identity.user',
        resourceId: user.id,
        source: 'http',
        metadata: {},
        meaningfulWithoutChanges: true,
      },
    );
  });
});
