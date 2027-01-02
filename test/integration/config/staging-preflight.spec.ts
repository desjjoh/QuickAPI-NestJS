import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  parseEnvFile,
  runStagingPreflight,
  validateStagingEnv,
} from '@/config/staging-preflight';

const valid = (): NodeJS.ProcessEnv => ({
  ...process.env,
  NODE_ENV: 'production',
  PUBLIC_API_URL: 'https://api.staging.acme.test',
  PUBLIC_WEB_URL: 'https://staging.acme.test',
  CORS_ORIGINS: 'https://staging.acme.test',
  DB_HOST: 'mysql',
  DB_PORT: '3306',
  DB_USER: 'quickapi',
  DB_PASSWORD: 'database-secret',
  DB_DATABASE: 'quickapi_staging',
  MYSQL_ROOT_PASSWORD: 'root-database-secret',
  MYSQL_DATABASE: 'quickapi_staging',
  MYSQL_USER: 'quickapi',
  MYSQL_PASSWORD: 'database-secret',
  DB_SYNC: 'false',
  REDIS_HOST: 'redis',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: 'redis-secret',
  OPERATIONS_TOKEN: 'operations-token-that-is-at-least-32-chars',
  METRICS_ENABLED: 'true',
  BULL_BOARD_ENABLED: 'false',
  JWT_SECRET_KEY: 'a'.repeat(64),
  REFRESH_SECRET_KEY: 'b'.repeat(64),
  CRYPTO_SECRET: 'c'.repeat(64),
  TRUST_PROXY: '172.20.0.0/24',
  INGRESS_NETWORK: 'staging-ingress',
  QUICKAPI_IMAGE:
    'registry.acme.test/quickapi@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  MAXMIND_ACCOUNT_ID: '123456',
  MAXMIND_LICENSE_KEY: 'maxmind-secret',
});

function rejects(change: Record<string, string>, message: RegExp): void {
  expect(() => validateStagingEnv({ ...valid(), ...change })).toThrow(message);
}

describe('staging preflight', () => {
  it('accepts a secure staging configuration', () => {
    expect(validateStagingEnv(valid()).DB_SYNC).toBe(false);
  });

  it('permits disabled Postmark without a token or sender in production mode', () => {
    const config = validateStagingEnv({
      ...valid(),
      POSTMARK_ENABLED: 'false',
      POSTMARK_SERVER_TOKEN: undefined,
      POSTMARK_FROM_EMAIL: undefined,
    });

    expect(config.POSTMARK_ENABLED).toBe(false);
  });

  it('rejects placeholder credentials when Postmark is enabled', () => {
    rejects(
      {
        POSTMARK_ENABLED: 'true',
        POSTMARK_SERVER_TOKEN: '__PLACEHOLDER__',
        POSTMARK_FROM_EMAIL: 'sender@example.test',
      },
      /POSTMARK_SERVER_TOKEN/,
    );
  });

  it('parses quoted values and inline comments using dotenv rules', () => {
    expect(
      parseEnvFile(
        'PASSWORD="value with spaces" # comment\nTOKEN=value#literal\n',
      ),
    ).toEqual({ PASSWORD: 'value with spaces', TOKEN: 'value' });
  });

  it('validates only the staging file instead of ambient process values', () => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'staging-preflight-'),
    );
    const filename = path.join(directory, '.env.staging');
    const input = valid();

    fs.writeFileSync(
      filename,
      Object.entries(input)
        .filter((entry): entry is [string, string] => entry[1] !== undefined)
        .map(([name, value]) => `${name}=${value}`)
        .join('\n'),
    );

    const previous = process.env.INGRESS_NETWORK;
    process.env.INGRESS_NETWORK = '';
    try {
      expect(runStagingPreflight(filename).DB_DATABASE).toBe(
        'quickapi_staging',
      );
    } finally {
      if (previous === undefined) delete process.env.INGRESS_NETWORK;
      else process.env.INGRESS_NETWORK = previous;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [
      { INGRESS_NETWORK: '', QUICKAPI_IMAGE: '' },
      /Missing staging deployment variables: INGRESS_NETWORK, QUICKAPI_IMAGE/,
    ],
    [{ REDIS_PASSWORD: '' }, /REDIS_PASSWORD/],
    [{ OPERATIONS_TOKEN: '' }, /OPERATIONS_TOKEN/],
    [
      { REDIS_PASSWORD: '__REPLACE_REDIS_PASSWORD_BEFORE_DEPLOYMENT__' },
      /placeholder/,
    ],
    [
      { PUBLIC_API_URL: 'http://api.staging.acme.test' },
      /PUBLIC_API_URL must use HTTPS/,
    ],
    [{ PUBLIC_WEB_URL: 'https://localhost' }, /real public hostname/],
    [{ CORS_ORIGINS: '*' }, /CORS_ORIGINS/],
    [{ TRUST_PROXY: '0.0.0.0/0' }, /TRUST_PROXY/],
    [{ TRUST_PROXY: 'true' }, /TRUST_PROXY/],
    [{ QUICKAPI_IMAGE: 'quickapi:staging' }, /immutable sha256 digest/],
    [
      { QUICKAPI_IMAGE: 'registry.acme.test/quickapi:git-abcdef123456' },
      /immutable sha256 digest/,
    ],
    [{ DB_SYNC: 'true' }, /DB_SYNC/],
    [{ STORAGE_DRIVER: 'local' }, /STORAGE_DRIVER/],
    [{ R2_BUCKET_NAME: '' }, /R2_BUCKET_NAME/],
    [{ R2_ENDPOINT: '' }, /R2_ENDPOINT/],
    [{ R2_PUBLIC_BASE_URL: '' }, /R2_PUBLIC_BASE_URL/],
  ])('rejects unsafe staging input %#', (change, message) =>
    rejects(change, message),
  );
});
