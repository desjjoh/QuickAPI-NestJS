import type { Response } from 'express';

import {
  getCsrfCookieName,
  getClearCsrfCookieOptions,
} from '@/config/cookie.config';
import { env } from '@/config/environment.config';
import { minute } from '@/common/constants/milliseconds.constants';
import { TokenService } from '@/modules/system/tokens/services/token.service';

import { SecurityApiService } from '@/modules/api/v1/security/services/security.service';

describe('SecurityApiService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('preserves HttpOnly and cookie scope when clearing the CSRF cookie', () => {
    const options = getClearCsrfCookieOptions();

    expect(options).toMatchObject({
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: env.COOKIE_SAME_SITE,
      path: env.COOKIE_PATH,
      domain: env.COOKIE_DOMAIN,
    });
    expect(options).not.toHaveProperty('maxAge');
    expect(options).not.toHaveProperty('expires');
  });

  it('returns csrf issued and expiry times as unix seconds matching configured cookie max age', async () => {
    const now = 1_714_490_000_123;
    jest.spyOn(Date, 'now').mockReturnValue(now);

    const tokenSvc = {
      createCsrfToken: jest.fn().mockReturnValue({
        secret: 'csrf-secret',
        token: 'csrf-token',
      }),
    } as unknown as TokenService;

    const res = {
      cookie: jest.fn(),
    } as unknown as Response;

    const svc = new SecurityApiService(tokenSvc);

    const dto = await svc.issueCsrf(res);

    const expectedIat = Math.floor(now / 1000);
    const expectedExp = Math.floor(
      (now + env.CSRF_COOKIE_MAX_AGE_MINUTES * minute) / 1000,
    );

    expect(dto).toEqual({
      token: 'csrf-token',
      iat: expectedIat,
      exp: expectedExp,
    });
    expect(dto.exp - dto.iat).toBe(env.CSRF_COOKIE_MAX_AGE_MINUTES * 60);
    expect(res.cookie).toHaveBeenCalledWith(
      getCsrfCookieName(),
      'csrf-secret',
      expect.objectContaining({
        httpOnly: true,
        maxAge: env.CSRF_COOKIE_MAX_AGE_MINUTES * minute,
      }),
    );
  });
});
