import { repositoryFixture } from '@/../test/helpers/repository.fixture';
import { MfaSettingsRepository } from '@/modules/domain/identity/repositories/mfa-settings.repository';
import { UserMfaSettingsEntity } from '@/modules/domain/identity/entities/mfa.entity';
jest.mock('nanoid', () => ({ customAlphabet: () => () => 'test-id' }));

import { BadRequestException } from '@nestjs/common';
import { createHash } from 'crypto';

import { AccountTokenType } from '@/config/token.config';
import {
  MfaChallengePurpose,
  MfaMethod,
} from '@/modules/domain/identity/entities/mfa.entity';
import { MfaService } from '@/modules/domain/identity/services/mfa.service';

describe('MfaService', () => {
  const user = {
    id: 'u1',
    identity: { email: 'user@test.dev' },
    profile: { name: { first: 'Ada', preferred: null } },
  };
  const settingsRepo = {
    findByUser: jest.fn(),
    manager: { create: jest.fn(), save: jest.fn() },
  };
  const tokenSvc = {
    createToken: jest.fn(),
    consumeMfaCode: jest.fn(),
    revokeActiveTokens: jest.fn(),
  };
  const emailSvc = { assertAvailable: jest.fn(), sendEmail: jest.fn() };
  let service: MfaService;
  beforeEach(() => {
    jest.clearAllMocks();
    settingsRepo.manager.create.mockImplementation((_entity, x) => x);
    tokenSvc.createToken.mockResolvedValue({
      id: 'm1',
      token: 'opaque',
      expires_at: new Date(),
    });
    service = new MfaService(
      repositoryFixture(
        settingsRepo,
        MfaSettingsRepository,
        UserMfaSettingsEntity,
      ) as never,
      tokenSvc as never,
      emailSvc as never,
    );
  });

  it('blocks email MFA sign-in before issuing a challenge when delivery is unavailable', async () => {
    const unavailable = new Error('Unavailable');
    settingsRepo.findByUser.mockResolvedValue({
      enabled: true,
      primary_method: MfaMethod.EMAIL_OTP,
    });
    emailSvc.assertAvailable.mockImplementationOnce(() => {
      throw unavailable;
    });

    await expect(service.createSignInChallenge(user as never)).rejects.toBe(
      unavailable,
    );
    expect(tokenSvc.createToken).not.toHaveBeenCalled();
    expect(emailSvc.sendEmail).not.toHaveBeenCalled();
  });

  it('returns null when sign-in MFA is not enabled', async () => {
    settingsRepo.findByUser.mockResolvedValue(null);
    await expect(
      service.createSignInChallenge(user as never),
    ).resolves.toBeNull();
  });

  it.each([
    [MfaChallengePurpose.SIGN_IN, true],
    [MfaChallengePurpose.ENABLE, false],
  ])(
    'creates a %s email challenge whose stored code is hashed',
    async (purpose, existing) => {
      settingsRepo.findByUser.mockResolvedValue(
        existing
          ? { enabled: true, primary_method: MfaMethod.EMAIL_OTP }
          : null,
      );
      const result = existing
        ? await service.createSignInChallenge(user as never)
        : await service.requestEnable(user as never);
      const creation = tokenSvc.createToken.mock.calls[0][0];
      const code = emailSvc.sendEmail.mock.calls[0][0].model.code;
      expect(result).toEqual(expect.objectContaining({ id: 'm1' }));
      expect(creation.metadata).toEqual({ purpose });
      expect(creation.mfaCodeHash).toBe(
        createHash('sha256').update(code).digest('hex'),
      );
      expect(creation.mfaCodeHash).not.toBe(code);
    },
  );

  it('rejects already enabled enrollment and unsupported methods', async () => {
    settingsRepo.findByUser.mockResolvedValue({ enabled: true });
    await expect(service.requestEnable(user as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    settingsRepo.findByUser.mockResolvedValue({
      enabled: true,
      primary_method: 'totp',
    });
    await expect(service.createSignInChallenge(user as never)).rejects.toThrow(
      'Unsupported MFA method.',
    );
  });

  it('verifies the exact challenge purpose and optional user', async () => {
    tokenSvc.consumeMfaCode.mockResolvedValue({ user });
    await expect(
      service.verifyChallenge(
        'm1',
        '123456',
        MfaChallengePurpose.SIGN_IN,
        'u1',
      ),
    ).resolves.toBe(user);
    expect(tokenSvc.consumeMfaCode).toHaveBeenCalledWith(
      'm1',
      AccountTokenType.EMAIL_MFA,
      '123456',
      { purpose: MfaChallengePurpose.SIGN_IN },
      'u1',
      settingsRepo.manager,
    );
  });

  it('enables new or existing settings and rejects duplicate enablement', async () => {
    settingsRepo.findByUser.mockResolvedValueOnce(null);
    await service.enable(user as never);
    expect(settingsRepo.manager.create).toHaveBeenCalled();
    expect(settingsRepo.manager.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        enabled: true,
        last_verified_at: expect.any(Date),
      }),
    );
    settingsRepo.findByUser.mockResolvedValue({ enabled: true });
    await expect(service.enable(user as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('disables MFA and revokes outstanding challenges', async () => {
    settingsRepo.findByUser.mockResolvedValue({
      id: 'settings',
      enabled: true,
    });
    await service.disable(user as never);
    expect(settingsRepo.manager.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        enabled: false,
        disabled_at: expect.any(Date),
      }),
    );
    expect(tokenSvc.revokeActiveTokens).toHaveBeenCalledWith(
      'u1',
      AccountTokenType.EMAIL_MFA,
      settingsRepo.manager,
    );
    settingsRepo.findByUser.mockResolvedValue(null);
    await expect(service.disable(user as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
