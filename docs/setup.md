# Setup

[Documentation index](../README.md#documentation)

## Prerequisites and Local Configuration

Run commands from the repository root in PowerShell or a POSIX shell. Use Node.js 22, npm, Docker Engine, Compose v2 with `--wait` support and `tar` on the host. Run `npm ci`, then copy
[.env.example](../.env.example) to a gitignored `.env` (`Copy-Item .env.example .env`
in PowerShell or `cp .env.example .env` in a POSIX shell). Preserve any existing `.env`.

Follow [Configuration](configuration.md) before starting. Set `NODE_ENV=development`,
choose a useful log level, replace secrets/provider placeholders, and align public
URLs, CORS, and cookies with your local frontend. R2 is the only supported upload
provider. Supply all six R2 settings. Leave `POSTMARK_ENABLED=false` for local startup without Postmark credentials. For [email-dependent operations](api-contracts.md#email-availability), enable Postmark and configure the token and sender. Use a dedicated development server and controlled recipients for live delivery tests. Obtain a MaxMind licence key for the download step.

## Start Dependencies and Application

```bash
docker compose up -d --wait mysql redis
npm run migration:run
npm run db:seed
npm run geoip:update
npm run start:dev
```

The first command waits for MySQL 8.4 and Redis 7 health checks. Docker service names resolve inside Compose. A host-run application uses the published localhost ports.

Local infrastructure is grouped under `quickapi-nestjs-dev`. Compose generates
project-scoped container/network/volume names instead of generic fixed names.
MySQL and Redis bind only to loopback (3307/6379). Test infrastructure belongs to
`quickapi-nestjs-test` and never shares these data stores. Tests use the inert
checked-in `.env.test`, not this development environment.

For a MySQL server outside Compose, configure the application sessions with
`time_zone = '+00:00'` so SQL defaults and TypeORM use UTC together.

The API never runs migrations or seeders automatically. Run `npm run db:seed` after migrations to populate required library and authorization records. The database-only runner executes Library, then Identity in one transaction and closes its connection on success or failure. A failed run rolls back every group and returns a nonzero exit code. Group completion logs describe execution. The final committed message confirms persistence.

Seeding is repeatable: existing reference records are preserved, and the role seeder adds missing baseline permissions without removing custom assignments. Consequently, rerunning seeding can restore deliberately removed baseline permissions. Review catalogue changes before deployment. Serialize seed jobs per database. Seeders do not replace schema migrations or deliberate updates to existing reference labels.

The development Compose API waits for its one-shot migration and seed services. A host-run API requires the commands above. `npm run test:db:prepare` applies migrations and seeds only the configured test database. Jest also seeds explicitly after resetting its disposable schema.

`npm run docker:redis:down` stops Redis without deleting its volume. `docker:status` shows services. `docker:api:up` runs the containerized API, whose production configuration has stricter validation. Disable Bull Board and supply valid deployment values before using that alternative. The host-run development flow above is simpler for code iteration.

## Startup Verification and Shutdown

With the example HTTP URLs, run the following in a second terminal. Use `curl.exe` on Windows if `curl` resolves to a PowerShell alias.

```bash
curl -fsS http://localhost:4000/health
curl -fsS http://localhost:4000/ready
curl -fsS http://localhost:4000/api/v1/public/library/startup
```

Expect HTTP 200, a readiness result with `ready: true` and a startup response containing countries, genders and time zones. Liveness alone does not verify dependency health.

| Symptom                                       | Next check                                                                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Validation or provider error before listening | Check inherited environment overrides, development mode, R2 fields and, if enabled, Postmark credentials. Keep diagnostic output private. |
| Connection refused or migration failure       | Run `npm run docker:status` and `npm run docker:mysql:logs`. Check host ports and the selected schema before retrying.                    |
| Missing GeoLite2 database                     | Check `tar`, download credentials and write access to `IP_LOCATION_DATA_DIR`. Rerun `npm run geoip:update` and restart.                   |
| `/ready` returns 503                          | Inspect the lifecycle and database checks, Redis logs and database connectivity. Wait for startup to finish before retrying.              |
| Empty reference data                          | Check migration status and the final seed commit against the same database as the API.                                                    |

Stop the watch process with Ctrl+C and wait for shutdown before running `npm run docker:stop`. Use `npm run docker:down` to remove development containers and networks while retaining named volumes. **Adding `--volumes` deletes Compose-managed data volumes.** Reserve that operation for disposable data.

## Database Changes

```bash
npm run migration:show
npm run migration:generate
npm run migration:run
```

Review generated SQL before applying it. Use `migration:create` for a hand-written migration, and `migration:revert` only against a known disposable database or a reviewed recovery plan. Reverts can destroy data and MySQL DDL is not fully transactional.

Production uses `migration:run:prod` against the compiled datasource, followed by `node dist/database/seed.js` (or `npm run db:seed:prod` where npm is available). Apply all pending migrations rather than naming historical files in tests or deployment instructions. Check entity metadata, migration discovery, forward/revert compatibility, and foreign-key supporting indexes together.

## Migration Baseline

Migration history starts with a baseline generated from the entity model, followed by forward migrations for subsequent schema changes. It is intended for a fresh database. It is not an upgrade path from the retired migration history. Do not apply it over an older populated schema or mark it as applied without verifying the schema. Reset only explicitly disposable local/test schemas before adopting this baseline.

Existing API behaviour and stored reference catalogues are validated against this baseline by the E2E suite. Future schema changes require new forward migrations. Do not edit the baseline after it has been deployed to a retained environment.

## GeoIP and Runtime Files

`geoip:update` downloads and validates Country and City databases under `IP_LOCATION_DATA_DIR`. Local downloads require `MAXMIND_LICENSE_KEY`. `MAXMIND_ACCOUNT_ID` is optional for that endpoint. A failed update preserves the last valid pair. Restart the API after updating. Readers do not automatically reopen files.

`UPLOAD_TMP_DIR` is scratch space for multipart files, not permanent object storage. Uploaded media lives in R2. Static `public/` assets and GeoIP data are separate concerns. Mounting `public/` does not implement local upload storage.

## Verification

See [Contributing](../CONTRIBUTING.md) for formatting and development conventions.

Use `npm run check` for formatting, lint, type checking, unit/in-process integration tests, and build. Use `test:cov` for coverage gates. See [Testing](testing.md) before starting E2E or smoke tests.

Application and test code use TypeScript `strict` mode and reject switch fallthrough. The build and E2E configurations inherit these protections from the root configuration. `npm run typecheck` checks both the main NodeNext configuration and the E2E bundler configuration. CI runs this same command. The individual commands are `typecheck:main` and `typecheck:e2e`. Dependency declaration checking remains skipped with `skipLibCheck`. Application/test checking is not weakened.

[package.json](../package.json) defines available commands. Local test-infrastructure
and E2E launchers are cross-platform Node scripts. See the [testing guide](testing.md).
