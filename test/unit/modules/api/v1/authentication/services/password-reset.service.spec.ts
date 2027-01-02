jest.mock('nanoid', () => ({ customAlphabet: () => () => 'test-id' }));

import { createHash } from 'crypto';
import { userFixture } from '@/../test/helpers/identity.fixtures';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import { AccountTokenType } from '@/config/token.config';
import {
  PasswordResetChallengeState,
  PasswordResetService,
} from '@/modules/api/v1/authentication/services/password-reset.service';

describe('PasswordResetService', () => {
  const user = userFixture({
    id: 'u1',
    identity: { email: 'user@test.dev' },
    profile: { name: { first: 'Ada', preferred: null } },
  });
  const tokenSvc = {
    createToken: jest.fn(),
    authorizeMfaCode: jest.fn(),
    consumeToken: jest.fn(),
  };
  const emailSvc = { assertAvailable: jest.fn(), sendEmail: jest.fn() };
  const refreshSvc = { revokeAllSessions: jest.fn() };
  const userSvc = {
    findByEmail: jest.fn(),
    updateUser: jest.fn(),
  };
  const credentials = {
    canAuthenticate: jest.fn(),
    currentUser: jest.fn(),
    assertCanAuthenticate: jest.fn(),
    hashPassword: jest.fn(),
    recordPasswordChanged: jest.fn(),
  };
  const record = jest.fn().mockResolvedValue({});
  const auditSvc = { capture: jest.fn(() => ({ record })), record };
  let service: PasswordResetService;

  beforeEach(() => {
    jest.clearAllMocks();
    userSvc.findByEmail.mockResolvedValue(user);
    credentials.canAuthenticate.mockReturnValue(true);
    credentials.currentUser.mockResolvedValue(user);
    credentials.recordPasswordChanged.mockResolvedValue(user);
    tokenSvc.createToken.mockResolvedValue({
      id: 't1',
      token: 'opaque',
      expires_at: new Date(),
    });
    service = new PasswordResetService(
      tokenSvc as never,
      emailSvc as never,
      userSvc as never,
      credentials as never,
      refreshSvc as never,
      auditSvc as never,
    );
  });

  it('rejects disabled reset requests before looking up the address', async () => {
    const unavailable = new Error('Unavailable');
    emailSvc.assertAvailable.mockImplementationOnce(() => {
      throw unavailable;
    });

    await expect(service.requestPasswordReset('user@test.dev')).rejects.toBe(
      unavailable,
    );
    expect(userSvc.findByEmail).not.toHaveBeenCalled();
    expect(tokenSvc.createToken).not.toHaveBeenCalled();
  });

  it('requests a reset with a hashed six-digit code and emails only the plaintext boundary value', async () => {
    await service.requestPasswordReset('user@test.dev');
    const creation = tokenSvc.createToken.mock.calls[0][0];
    const code = emailSvc.sendEmail.mock.calls[0][0].model.code;
    expect(code).toMatch(/^\d{6}$/);
    expect(creation).toEqual(
      expect.objectContaining({
        user,
        type: AccountTokenType.PASSWORD_RESET,
        metadata: { state: PasswordResetChallengeState.PENDING },
      }),
    );
    expect(creation.mfaCodeHash).toBe(
      createHash('sha256').update(code).digest('hex'),
    );
    expect(creation.mfaCodeHash).not.toBe(code);
    expect(auditSvc.record).toHaveBeenCalledWith({
      event: 'identity.password_reset.requested',
      domain: 'identity',
      actorType: 'anonymous',
      subjectType: 'user',
      subjectId: 'u1',
      resourceType: 'identity.user',
      resourceId: 'u1',
      source: 'http',
      metadata: {},
    });
  });

  it.each([
    ['unknown', null, true],
    ['inactive', user, false],
  ])('silently ignores an %s account', async (_label, found, active) => {
    userSvc.findByEmail.mockResolvedValue(found);
    credentials.canAuthenticate.mockReturnValue(active);
    await service.requestPasswordReset('x@test.dev');
    expect(tokenSvc.createToken).not.toHaveBeenCalled();
    expect(emailSvc.sendEmail).not.toHaveBeenCalled();
  });

  it('authorizes a correctly purposed reset code', async () => {
    const authorized = {
      id: 't1',
      token: 'authorization',
      expires_at: new Date(),
    };
    tokenSvc.authorizeMfaCode.mockResolvedValue(authorized);
    await expect(
      service.verifyPasswordResetCode('user@test.dev', '123456'),
    ).resolves.toBe(authorized);
    expect(tokenSvc.authorizeMfaCode).toHaveBeenCalledWith(
      expect.objectContaining({
        pendingMetadata: { state: 'pending' },
        verifiedMetadata: { state: 'verified' },
      }),
    );
  });

  it.each([
    ['missing', null, true],
    ['inactive', user, false],
  ])('rejects verification for a %s account', async (_label, found, active) => {
    userSvc.findByEmail.mockResolvedValue(found);
    credentials.canAuthenticate.mockReturnValue(active);
    await expect(
      service.verifyPasswordResetCode('x', '123456'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('consumes the authorization, hashes the password, records metadata, and revokes every session', async () => {
    tokenSvc.consumeToken.mockResolvedValue({ user });
    credentials.hashPassword.mockResolvedValue('password-hash');
    await service.confirmPasswordReset('t1', 'authorization', 'new-password');
    expect(tokenSvc.consumeToken).toHaveBeenCalledWith(
      't1',
      AccountTokenType.PASSWORD_RESET,
      'authorization',
      { state: 'verified' },
      { state: 'consumed' },
    );
    expect(credentials.hashPassword).toHaveBeenCalledWith('new-password');
    expect(userSvc.updateUser).toHaveBeenCalledWith(user, {
      identity: { password: 'password-hash' },
    });
    expect(credentials.recordPasswordChanged).toHaveBeenCalledWith(user);
    expect(refreshSvc.revokeAllSessions).toHaveBeenCalledWith('u1');
    expect(emailSvc.sendEmail).toHaveBeenCalled();
    expect(auditSvc.capture).toHaveBeenCalledWith(user);
    expect(auditSvc.record).toHaveBeenCalledWith(user, {
      event: 'identity.password_reset.completed',
      domain: 'identity',
      actorType: 'anonymous',
      actorId: null,
      subjectType: 'user',
      subjectId: 'u1',
      resourceType: 'identity.user',
      resourceId: 'u1',
      source: 'http',
      metadata: {},
      meaningfulWithoutChanges: true,
    });
  });

  it('rejects an inactive account without changing a password or revoking sessions', async () => {
    tokenSvc.consumeToken.mockResolvedValue({ user });
    credentials.assertCanAuthenticate.mockImplementation(() => {
      throw new ForbiddenException();
    });
    await expect(
      service.confirmPasswordReset('t1', 'authorization', 'new'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(credentials.hashPassword).not.toHaveBeenCalled();
    expect(refreshSvc.revokeAllSessions).not.toHaveBeenCalled();
  });
});
