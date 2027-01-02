# Configuration

[Documentation index](../README.md#documentation)

## Sources and Validation

[.env.example](../.env.example) documents host-development settings.
[.env.staging.example](../.env.staging.example) documents the staging contract.
[environment.schema.ts](../src/config/environment.schema.ts) defines accepted
values, defaults, and cross-field validation. Treat the schema and maintained
examples as the configuration reference rather than copying every default into
another table.

[Environment loading](../src/config/environment.config.ts) uses `.env.test` when
`NODE_ENV=test` is already set, otherwise `.env`. Supplied process variables take
precedence over dotenv values. Validation runs before startup and invalid
configuration stops the process. Restart after changing environment settings.
Copying an updated example does not update an existing local `.env`.

## Host Development

Follow [Setup](setup.md) for installation and startup commands. Never commit `.env`.

Adjust the example before local startup.

- Set `NODE_ENV=development` and a useful `LOG_LEVEL` rather than the sample test/silent values.
- Generate three distinct secrets for `JWT_SECRET_KEY`, `REFRESH_SECRET_KEY`, and `CRYPTO_SECRET`. Run the following command separately for each, then place the result only in private configuration.

  ```bash
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  ```

- With `HTTPS_ENABLED=false`, use matching HTTP public API/web URLs and CORS origins. `PORT` is required. The example uses 4000.
- Keep `Idempotency-Key` in `CORS_ALLOWED_HEADERS` alongside `Content-Type`, `Authorization`, and `X-CSRF-Token`. Existing `.env` files are not updated when examples change. Restart the API after editing environment values. A browser preflight rejecting this header prevents the actual mutation from reaching the controller.
- The development MySQL service uses host port 3307 and the disposable development credentials in the example. Keep `DB_SYNC=false`.
- Development Redis uses host port 6379 without authentication. Leave `REDIS_PASSWORD` empty for that topology only. Deployed Redis must use its configured credentials.
- Swagger is opt-in but is not operations-key protected. Restrict it at ingress outside development. Metrics and diagnostics use an operations credential outside development. Development guards bypass the flag/key checks. Do not reuse an end-user token for operations access.
- `POSTMARK_ENABLED` defaults to `false`. The [email module](../src/modules/system/email/email.module.ts) registers the Postmark client, email queues and delivery workers only when enabled. See [email-dependent requests](api-contracts.md#email-availability) for the effect on authentication. Omit `POSTMARK_SERVER_TOKEN` and `POSTMARK_FROM_EMAIL` when disabled. When enabled, supply a non-blank server token and a verified sender address. The default `POSTMARK_MESSAGE_STREAM` is `outbound`. Restart after changes.
- The [transport](../src/modules/system/email/services/email-transport.service.ts) rejects disabled sends even if credentials are present. Review [pending email behaviour](reliability.md#identity-security-and-durable-email) before enabling delivery.
- **Cloudflare R2 is the only supported storage provider.** `STORAGE_DRIVER` accepts only `r2` and defaults to it when omitted. All six R2 settings are required at startup in every environment. Replace reference placeholders with valid credentials/URLs before using uploads. Unsupported drivers and missing/blank settings are rejected. Permanent uploads live in R2, while `UPLOAD_TMP_DIR` is scratch space and `public/` serves static assets.
- Set a MaxMind licence key and initialize both GeoLite2 databases before starting the app.

For app-owned local TLS, create certificates and configure `HTTPS_KEY_PATH`/`HTTPS_CERT_PATH`, HTTPS URLs, and cookie settings consistently. Reverse-proxy TLS termination instead uses HTTP inside the trusted network. See [deployment](deployment.md).

## Development, Test, and Staging Targets

| Context          | Configuration                               | MySQL                      | Redis                                    |
| ---------------- | ------------------------------------------- | -------------------------- | ---------------------------------------- |
| Host development | `.env`, project `quickapi-nestjs-dev`       | localhost:3307, persistent | localhost:6379, persistent               |
| Local E2E        | `.env.test`, project `quickapi-nestjs-test` | 127.0.0.1:3308, disposable | 127.0.0.1:6380, authenticated/disposable |
| Staging          | Injected values and `.env.staging`          | Internal Compose service   | Internal Compose service                 |

Compose services reach dependencies by internal service name and port, not the
host-published development/test ports. Never copy development data-store targets
into test configuration. The [test bootstrap](../test/load-test-env.ts) selects
connections from `TEST_DB_*` and `TEST_REDIS_*` independently of ordinary
`DB_*`/`REDIS_*` values. See [test safety](testing.md#disposable-e2e-infrastructure).

Staging uses a secret-backed environment and the immutable image selected by
`QUICKAPI_IMAGE`. Run the staging preflight and Compose rendering checks described
in [Deployment](deployment.md#staging-compose-contract). These validate configuration,
not provider availability or a completed deployment.

## Validation Boundaries

- The schema accepts `development`, `test` and `production`. Staging runs in production mode. The [staging preflight](../src/config/staging-preflight.ts) parses the specified file directly. Keep its values aligned with Compose interpolation, including matching `MYSQL_*` and `DB_*` database, user and password settings.
- Each application secret above requires at least 32 characters. Production also checks for distinct values, rejects example sentinels and checks the encoding expected for at least 32 random bytes. Generate the randomness separately. Keep `CRYPTO_SECRET` consistent across replicas with [pending email](reliability.md#identity-security-and-durable-email).
- Production rejects `DB_SYNC=true` and `BULL_BOARD_ENABLED=true`. The host example enables Bull Board. Keep it private or turn it off.
- Documentation, metrics and detailed diagnostics default to disabled. Outside development, enabling either metrics or diagnostics requires `OPERATIONS_TOKEN` of at least 32 characters. See [operational access](security.md#operational-access) for guard behaviour.

## Throttling Settings

The [application module](../src/modules/app.module.ts) uses `GLOBAL_THROTTLE_LIMIT` (default `200`) and `GLOBAL_THROTTLE_TTL_MINUTES` (default `1`) as the fallback quota for each client IP and route handler. Both settings accept positive integers. Set the window explicitly to `60` for an hourly fallback.

Nest applies the handler policy first, then the controller policy, then the fallback. A [route policy](../src/config/throttle-policy.config.ts) replaces the fallback for that handler. Configure [cross-route limits at ingress](deployment.md#aggregate-rate-limiting). See [rate limiting](security.md#rate-limiting) for enforcement and proxy requirements.

## Settings by Responsibility

| Settings                                                                                       | Responsibility and detailed contract                                                                                                |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `APP_*`, `NODE_ENV`, `PORT`, `LOG_LEVEL`                                                       | Runtime identity, execution mode, and logging                                                                                       |
| `PUBLIC_*`, `CORS_*`, `HTTPS_*`, `COOKIE_*`, `TRUST_PROXY`                                     | Browser transport and trusted ingress. See [Security](security.md#browser-and-proxy-boundaries)                                     |
| `DB_*`                                                                                         | Database identity, TLS, pool capacity, and connection budgets. Use explicit migrations and keep production synchronization disabled |
| `REDIS_*`, throttle settings                                                                   | Shared queue/throttling dependencies. See [Security](security.md#rate-limiting)                                                     |
| Token secrets/expiry, refresh and CSRF cookie settings                                         | Authentication and cookie lifetimes. See [Security](security.md#identity-and-authorization)                                         |
| `DOCUMENTATION_ENABLED`, `METRICS_ENABLED`, `DETAILED_DIAGNOSTICS_ENABLED`, `OPERATIONS_TOKEN` | Independently controlled operational surfaces. See [Security](security.md#operational-access)                                       |
| `REQUEST_*`, `HEADER_*`, allowed method/content-type settings                                  | HTTP admission and deadlines. See [API contracts](api-contracts.md#request-deadlines)                                               |
| `STORAGE_*`, R2 settings, `UPLOAD_TMP_DIR`                                                     | Permanent R2 objects and temporary local uploads. See [Image processing](image-processing.md)                                       |
| Postmark, email, and GeoIP settings                                                            | Delivery and geolocation providers. See [Reliability](reliability.md) and [Setup](setup.md#geoip-and-runtime-files)                 |

Pool, worker, upload, and timeout limits must fit the resources and topology of the
actual deployment. Review the schema for exact units and accepted ranges. Do not
put production secrets in examples, test configuration, images, or browser bundles.
