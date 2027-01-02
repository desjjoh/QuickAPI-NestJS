# Testing and Coverage

[Documentation index](../README.md#documentation)

Run commands from the repository root after `npm ci`. The [CI workflow](../.github/workflows/ci.yml) uses Node.js 22. Unit and in-process integration tests run independently of the disposable end-to-end (E2E) services.

## Fast Checks

```bash
npm test
npm run test:unit
npm run test:integration
npm run test:cov
npm run check
```

`npm run test:release` runs dependency-free Node tests of release gating, exception scopes/expiry, scanner failures, evidence tampering, and publication ordering. It does not build, scan, authenticate to a registry, or publish. CI runs these tests before release eligibility. `npm run release:check` separately builds and scans a real local production candidate, retaining Open Container Initiative (OCI) provenance and a software bill of materials (SBOM) and complete findings under ignored `.release-check/`. It never pushes an image. Critical findings require remediation or explicit reviewed exceptions, even without a fix. HIGH/lower findings remain visible.

The optional `RELEASE_REGISTRY_TEST=true` transport regression requires `RELEASE_TEST_ARCHIVE` and `RELEASE_TEST_EVIDENCE` pointing to an approved local candidate. It copies that candidate only into a newly created private Docker registry/network with no host ports, verifies digest/attestation preservation, then removes those test containers/network. It never uses production credentials or contacts GitHub. Registry permission behaviour still needs environment-specific verification.

`npm test` includes all suites beneath `test/unit` and `test/integration`. Both directories mirror the paths beneath `src` (for example, `src/modules/domain/identity/services/user.service.ts` is tested by `test/unit/modules/domain/identity/services/user.service.spec.ts`). Unit tests isolate behaviour with mocked dependencies. Integration tests exercise real component boundaries such as the Nest HTTP pipeline, TypeORM SQL/metadata, and filesystem/image processing. They do not require live providers or the E2E database. Classify by behaviour, not by filename. E2E suites remain in `test/e2e`, and shared support stays in `test/helpers` and `test/unit`.

CI selects the two categories by directory, not an `integration.spec.ts` suffix. Coverage targets production files beneath `src`, not test files. `npm run check` also checks formatting, lint, types, and build, but does not start Docker or run E2E. Shared unit-test conventions are in [test/unit](../test/unit/README.md).

Test setup explicitly selects the supported R2 driver and supplies inert R2 credentials/URLs before configuration loads, independent of a developer's `.env`. Storage tests mock the SDK or replace `StorageService` with an in-memory provider. They do not enable a nonexistent local driver or use live bucket credentials.

## Dependency Security in Base CI

`npm run test:security` exercises the dependency-audit gate without network access,
including critical blocking and nonblocking high findings, exact exception matching, UTC expiry, the 30-day
exception limit, malformed evidence, command failures, and separate development
reporting. `npm run check` includes these tests.

`npm run security:audit` performs real production and full-tree npm audits. CI's
`Dependency security` job blocks both `Check` and `Staging deployment gate` on
unexcepted production critical findings or invalid/unavailable evidence.
Development-only findings are reported separately and do not block by severity.
Reports and the empty-by-default register are retained even on failure. See the
[dependency audit policy](../security/dependency-audit-exceptions.md). The production
image scan runs separately from the npm audit.
Neither audit command installs updates or applies fixes automatically.

## Disposable E2E Infrastructure

E2E global setup **drops, migrates, and seeds the selected schema**. Never point these tests at development, staging, or production data. Safety requires explicit `TEST_DB_ENABLED=true`, `NODE_ENV=test`, `DB_SYNC=false`, and an active database exactly matching `TEST_DB_DATABASE`. A name containing “test” is not sufficient protection.

Tests load the checked-in, inert [`.env.test`](../.env.test), never development
`.env` or `.env.example`. `test/load-test-env.ts` selects database and Redis
connections exclusively from `TEST_DB_*` and `TEST_REDIS_*`. Inherited ordinary
`DB_*`/`REDIS_*` values cannot redirect tests. CI can override the test-scoped
values, including an empty Redis password. External provider clients remain
fake/disabled. Do not put real credentials in this file.

The bootstrap forces `POSTMARK_ENABLED=false` and replaces inherited sender and token values with inert fixtures. The [email module tests](../test/integration/modules/system/email/email.module.spec.ts) check disabled startup, blocked sends and expiry. A separate Nest test module injects a fake repository, queue and transport to exercise rendering, encryption, dispatch, retry, duplicate delivery and erasure without external services.

[Email unit tests](../test/unit/modules/system/email) check strict identifier-only jobs, retry identity, rejection of compiled messages and dead-letter validation. [Queue event tests](../test/unit/common/providers/queue.provider.spec.ts) inject sensitive failure details and verify that the DLQ and logs exclude them, including when forwarding fails.

HTTP authentication tests override `EmailService` with an [in-memory capture](../test/e2e/authentication/authentication-e2e.helpers.ts). The [delivery suite](../test/e2e/authentication/security-delivery.e2e-spec.ts) explicitly constructs its own outbox and worker with disposable MySQL and Redis and a fake transport. Keep the application flag disabled for both test paths.

Development uses Compose project `quickapi-nestjs-dev` with persistent volumes.
The [test topology](../docker-compose.test.yml) uses `quickapi-nestjs-test`,
loopback MySQL port 3308 and authenticated Redis port 6380, and tmpfs storage.
Stopping/removing test containers discards their data. Development ports are
3307/6379. Containers and networks use project-scoped generated names.

### Managed Local E2E (PowerShell and POSIX)

```bash
npm run test:e2e:local
```

The cross-platform Node launcher validates the test target, starts and waits for
the disposable test dependencies, runs Jest, and tears down the test project on
success, failure, or handled interruption. Test failures retain their exit code.
A cleanup failure also fails an otherwise successful run. No Bash or inline
environment assignments are needed. `npm run check:e2e` uses this managed path.
Run one invocation at a time per test topology: schema resets are destructive.

To isolate the account profile suite, pass Jest arguments through the launcher.

```bash
npm run test:e2e:local -- --runInBand --runTestsByPath test/e2e/account/profile.e2e-spec.ts
```

### Manual Infrastructure and CI

```bash
npm run test:infra:up
npm run test:e2e
npm run test:infra:down
```

`test:e2e` runs Jest against already provisioned test services without managing
Docker. CI uses this path with separate service containers per shard. Global
setup drops, migrates, and seeds the test schema. `test:db:prepare` is an optional
migration-and-seeding command, not required before E2E. `test:infra:logs` shows local
test service logs. Managed infrastructure commands reject targets that differ
from the local test Compose topology. Use the direct runner for custom CI targets.

Safety checks reject protected database names, development/root users, mismatched
schema names, and nonlocal hosts. An exceptional CI host requires an explicit
`TEST_DB_ALLOWED_HOSTS` allowlist. Redis has a separate
`TEST_REDIS_ALLOWED_HOSTS` allowlist. `test:infra:down` only targets
`quickapi-nestjs-test`. It never tears down the development project.

For teardown diagnostics, append `--detectOpenHandles`. Do not use `--forceExit`
to hide leaked connections/workers. Unit/component tests still do not require Docker.

## Adding Regression Tests

Mirror the affected source path and use the [unit builders](../test/unit/README.md) for isolated collaborators. Use [shared helpers](../test/helpers) for fixtures that cross suites. Exercise request parsing and guard ordering through the HTTP pipeline. Use disposable MySQL and Redis for lock contention, commit visibility and queue recovery. Assert persisted state after both success and failure, including the absence of partial writes.

## Regression Map

The [v1 policy inventory](../test/unit/modules/api/v1/throttle-policies.spec.ts) checks that each mounted handler has an explicit throttle policy. The [HTTP suite](../test/integration/common/throttling/throttler.guard.spec.ts) checks quota precedence, handler isolation and HTTP 429 responses using in-process storage. The [Redis suite](../test/e2e/throttling/redis-throttler.storage.e2e-spec.ts) checks atomic counters, shared blocks and expiry across independent connections on disposable infrastructure.

| Boundary                                                                                         | Suites                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database-backed claims, rollback, 204 replay, expiry/concurrency                                 | [idempotency](../test/e2e/idempotency/idempotency.e2e-spec.ts)                                                                                                                                                                                            |
| Admin authorization, revisions, deletion, replay, audit                                          | [users](../test/e2e/administration/users.e2e-spec.ts)                                                                                                                                                                                                     |
| Profile settings/contact/avatar replay, foreign-key rollback, permission loss, upload validation | [profile](../test/e2e/account/profile.e2e-spec.ts)                                                                                                                                                                                                        |
| Registration and verification                                                                    | [registration](../test/e2e/authentication/registration.e2e-spec.ts), [verification](../test/e2e/authentication/email-verification.e2e-spec.ts)                                                                                                            |
| MFA, reset, credentials, sessions                                                                | [MFA](../test/e2e/authentication/mfa.e2e-spec.ts), [reset](../test/e2e/authentication/password-reset.e2e-spec.ts), [credentials](../test/e2e/authentication/account-credentials.e2e-spec.ts), [sessions](../test/e2e/authentication/sessions.e2e-spec.ts) |
| Encrypted email intents, cancellation/expiry/retry, real Redis worker with fake transport        | [security delivery](../test/e2e/authentication/security-delivery.e2e-spec.ts)                                                                                                                                                                             |
| Storage intents, upload reconciliation, reference fencing, retries/DLQ                           | [storage cleanup](../test/e2e/storage/storage-cleanup.e2e-spec.ts)                                                                                                                                                                                        |
| User repository against MySQL                                                                    | [user repository](../test/e2e/repositries/user.repository.e2e-spec.ts)                                                                                                                                                                                    |
| Account activity visibility                                                                      | [activity](../test/e2e/account/activity.e2e-spec.ts)                                                                                                                                                                                                      |
| Dependency readiness                                                                             | [readiness](../test/e2e/ready.e2e-spec.ts)                                                                                                                                                                                                                |

HTTP test apps replace background dispatchers and pause their storage cleanup workers to isolate request assertions. Dedicated delivery/cleanup tests create uniquely named queues/workers and exercise real Redis with fake external providers. Passing HTTP tests alone does not prove automatic production worker delivery or real-provider availability.

Use event/subject-filtered audit assertions or a captured baseline. Authentication fixture setup can legitimately add events. Do not log EXPLAIN plans, raw email payloads, tokens, or other sensitive data in passing tests.

## Coverage Gates

Jest instruments services, processors, guards, and repositories, including unimported files. DTOs, migrations, bootstrap, tests, and generated artifacts are excluded from that instrumentation. Schema behaviour is checked through migration/topology tests instead.

[package.json](../package.json) defines the following coverage gates. CI limits the coverage run to unit tests and runs integration tests separately.

- Global: branches 40%, functions 45%, lines/statements 65%.
- Identity services: branch coverage 75%.
- Permission guard: branch coverage 90%.
- Authentication and account API services: branch coverage 75%.

Thresholds are a baseline, not security sign-off. Require tests for security-sensitive allow/deny, expiry, replay, revocation, lockout, rollback, and error mapping. Review the HTML report in `coverage/lcov-report`. Do not lower gates to hide a known missing security branch.

## CI and Production-Image Checks

[CI](../.github/workflows/ci.yml) runs for pushes and pull requests to `main`, `staging`, and `dev`, plus manual dispatch. It separates formatting, lint, type checking/build, unit coverage, integration, two E2E shards, production-image migration/readiness, and production topology smoke checks and container scanning.

The production topology job builds once and saves the image by immutable Docker ID.
Trivy scans that archive. The [shared scanner](../.github/scripts/release-check.cjs)
checks the reported image ID against the archived configuration digest and applies
the [container policy](../security/container-vulnerability-exceptions.md). The
topology still runs against the same ID after a scan failure. Both **Check** and
**Staging deployment gate** require the combined job to pass.

For a failure, open `smoke-image-security-<run_attempt>` in the CI artifacts.
Start with `scan.log` for export or scanner errors. A completed evaluation also
records `vulnerabilities.json`, `gate.json` and `smoke-image.json` with the
configuration digest and scanner identity. The artifact includes the exception
register, SARIF and summary when available. The image archive stays on the runner.

To exercise the topology locally without the CI scan, run the following.

```bash
npm run test:smoke
```

This command requires Docker/Compose and Bash, plus outbound HTTPS for public MaxMind test databases. It builds the production image and runs an immutable-image disposable topology with authenticated MySQL/Redis, staging preflight, fresh GeoLite initialization, compiled migrations, the non-root API, HTTP policy/readiness probes, graceful shutdown, then compiled migration revert/forward.

The smoke test also rejects runtime package managers and exercises real Sharp
WebP encoding and bcrypt hashing inside the production container. Operational
commands execute compiled entry points directly with Node, without npm. These
checks protect the minimal-runtime/native-library boundary, not just TypeScript
behaviour on the host.

The script removes disposable containers, networks and volumes on exit. Run `npm run test:smoke:config` in a POSIX shell to check Compose rendering only. Neither command is a real-provider test or a production deployment.

### Shutdown Diagnostics

The [smoke script](../.github/scripts/ci-smoke.sh) sends `SIGTERM` to the API and waits up to 25 seconds for it to exit. A timeout returns `124`. The container must exit with code zero before the schema can be reverted. Diagnostic probes run after the wait and before teardown. They do not extend the deadline.

Compare runs using the `production-smoke-logs-<run_attempt>` and `applied-migrations-<sha>-<run_attempt>` CI artifacts. Both jobs retain evidence on success and failure. Locally, save `smoke-logs/` between attempts because the next run reuses the filenames.

| Evidence           | What to check                                                                                                                                                                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shutdown.log`     | Scenario, image and container IDs, UTC signal and observation times, wait status, Docker state, exit code, OOM flag and start/finish times. MySQL `SELECT 1` and Redis `PING` probe each service locally with authentication. These checks cannot establish whether an API connection was blocked earlier. |
| `shutdown-api.log` | Timestamped API output. Filter for `"trace":"shutdown"`. Pair `begin` with `complete` or `failed` by ID. Durations and elapsed times use milliseconds. Parallel intervals overlap.                                                                                                                         |
| Other service logs | On failure, compare timestamped Compose logs with the last observed operation. Restrict access to logs and avoid sharing credentials or payloads.                                                                                                                                                          |

The [smoke-only preload](../.github/scripts/shutdown-trace.cjs) observes lifecycle services, Nest, HTTP, dispatcher sweeps, queue and worker closure, Redis throttling and database teardown. Every five seconds, `waiting` lists open operations and counts of active Node resource types. A blocked event loop can delay these samples. `unavailable` means a hook could not be observed. `finish` reports total elapsed time and the number of rejected service callbacks. Inspect individual failures too, since a framework may handle a rejection internally. A zero exit code alone cannot confirm that every hook succeeded.

For local reproduction, run the same built image repeatedly from the repository root in Bash. Run one topology at a time.

```bash
docker build --tag quickapi-nestjs:ci .
for scenario in standard idle traffic; do
  status=0
  SMOKE_SHUTDOWN_SCENARIO="$scenario" bash .github/scripts/ci-smoke.sh || status=$?
  mkdir -p "smoke-logs/$scenario"
  cp smoke-logs/*.log "smoke-logs/$scenario/"
  if (( status != 0 )); then exit "$status"; fi
done
```

The default `standard` scenario signals immediately after the HTTP probes. `idle` allows six seconds without test traffic, spanning a scheduled dispatcher interval. `traffic` sends bounded readiness requests around shutdown. Neither guarantees overlap with a sweep or request. Use the timing evidence to establish what actually ran. The [intermittent timeout](backlog.md#intermittent-production-image-shutdown-timeout) remains open.

Release review should use evidence from the exact release commit, including failures that prevent suites from reaching their tests. Do not embed transient suite counts or “tests not run here” notes in product documentation. See [deployment](deployment.md) and [remaining gaps](backlog.md).
