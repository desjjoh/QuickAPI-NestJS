# Deployment and Operations

[Documentation index](../README.md#documentation)

The checked-in staging topology and release workflows define the deployment contract. Hosting, ingress, secrets and backup ownership remain environment-specific.

The current migration chain initializes a fresh schema from a baseline and then applies subsequent forward migrations. It cannot be applied over a schema from the retired migration history. Use a new database, or explicitly reset a disposable environment. Retained environments require a separately reviewed migration path.

## Build and Deployment Requirements

Run commands from the repository root. Use `npm ci` and `npm run build` for a host build in `dist/`, or `npm run docker:build` for a local [runtime image](../Dockerfile). Local builds do not publish an image. Use the [release workflow](../.github/workflows/release-image.yml) for the deployment digest.

Prepare the target environment before starting the API.

- Inject secrets and environment variables through the hosting platform.
- Run all pending database migrations, then the reference-data seed command, before starting or replacing API instances. Serialize these jobs per database.
- Keep `DB_SYNC=false` in production.
- Use `STORAGE_DRIVER=r2` (the only supported provider, also the default) with all R2 credentials, bucket, endpoint, and public URL configured. Production rejects the shipped credential placeholders. Configuration validation does not verify provider connectivity or permissions. Verify both against the actual R2 bucket before rollout.
- Use HTTPS publicly and configure [aggregate rate limiting](#aggregate-rate-limiting) at ingress.
- Set `COOKIE_SECURE=true` for HTTPS environments.
- Use `/ready` for readiness checks.
- For staging, keep `DOCUMENTATION_ENABLED=false`, `METRICS_ENABLED=true`, and
  `DETAILED_DIAGNOSTICS_ENABLED=false` by default. Give the metrics scraper a
  randomly generated `OPERATIONS_TOKEN` (at least 32 characters), send it as
  `X-Operations-Key`, and additionally restrict operational routes to a private
  network at the ingress when possible. Temporarily enable documentation or
  detailed diagnostics only when needed.
- Do not bake `.env`, certificates, runtime uploads, or local temp files into the image.

## Aggregate Rate Limiting

The deployment owner configures a shared request budget across public API routes at the reverse proxy or gateway. [Staging Compose](../docker-compose.staging.yml) expects an external ingress. Neither Compose nor the application preflight installs or verifies this policy.

1. Route public traffic through the limiter and prevent direct public access to the API port. Follow the [proxy trust rules](security.md#browser-and-proxy-boundaries).
2. Define how ingress identifies clients and shares counters across instances. Select a sustained rate and burst allowance from measured traffic and capacity. Include shared IPs, concurrent browser tabs and session renewal in the workload. Give internal probes and monitoring an explicit access policy.
3. In an isolated deployment, temporarily set a low aggregate threshold. Send requests from one client across multiple handlers while staying below each [route quota](security.md#rate-limiting). Confirm the ingress logs a rejection and the rejected request never reaches the API. Verify recovery after the configured interval.
4. Restore the intended ingress policy. Verify that an individual route can still return its own HTTP 429 below the aggregate threshold and that readiness probes remain healthy. Monitor ingress and application rejections separately.

See [ADR-0004](adr/0004-aggregate-rate-limiting-at-ingress.md) for the decision and trade-offs.

## Staging Compose Contract

Use [staging Compose](../docker-compose.staging.yml) independently of the development definition. Prepare the external ingress network, registry access and a restorable backup before rollout. On first setup only, copy [.env.staging.example](../.env.staging.example) to `.env.staging` and inject the target values from secret storage. Preserve existing configuration. Install host dependencies with `npm ci` before the TypeScript preflight.

Set `QUICKAPI_IMAGE` to the registry path followed by `@sha256:` and the approved 64-digit hexadecimal digest. [Preflight](../src/config/staging-preflight.ts) rejects tag-only references. The staging preflight requires database, Redis, token, operations, GeoIP and object-store credentials. Supply Postmark credentials when `POSTMARK_ENABLED=true`. Keep the flag consistent across all workers sharing a queue. It also requires the actual HTTPS `PUBLIC_API_URL`, HTTPS
`PUBLIC_WEB_URL`/`CORS_ORIGINS`, the external `INGRESS_NETWORK`, and a narrow
`TRUST_PROXY` ingress address or CIDR allowlist. Do not use localhost, example
domains, a wildcard CORS origin, or a trust-all proxy setting.

```bash
npm run staging:preflight
docker compose --env-file .env.staging -f docker-compose.staging.yml config --quiet
docker compose --env-file .env.staging -f docker-compose.staging.yml up -d api
```

Targeting `api` starts its dependencies, including migration, seed and GeoLite initialization. Inspect `docker compose --env-file .env.staging -f docker-compose.staging.yml ps -a` for failed jobs. Stop rollout on failure, review the affected service logs and verify database state before retrying. Require HTTP 200 from `/ready` through the intended network path before routing traffic.

## Release Images and Supply-Chain Evidence

The runtime is a minimal Alpine image containing Node, compiled application code,
production dependencies, and required native libraries. Build and runtime stages
share `ALPINE_VERSION` to keep musl/native-module compatibility. npm, npx, Yarn,
and Corepack are build-time tools and are not copied into the deployed image.
Preflight, TypeORM migrations, reference-data seeding, and GeoIP initialization run directly with Node.
Container overrides must not invoke `npm run`. Host-development npm scripts
remain available. Update the shared Alpine version deliberately and validate
native dependencies and the production topology together.

Base CI requires the [production smoke image scan](testing.md) and a separate
production-dependency audit. The CI scan covers the local Docker image. Release
approval requires a fresh scan of the exact OCI candidate with its own SBOM and
provenance, since the build inputs and vulnerability database can change. See
[Security](security.md#dependency-and-image-security) for blocking severities and
[the dependency policy](../security/dependency-audit-exceptions.md) for exact
exception and evidence rules.

After the `CI` workflow succeeds on `main` or `staging`, the
`.github/workflows/release-image.yml` workflow builds and scans the production
candidate once, then publishes the approved manifest with the full commit SHA and `package.json` version
tags. Set the repository variables `CONTAINER_REGISTRY` and
`CONTAINER_REPOSITORY` to select a registry/repository (they default to GitHub Container Registry (GHCR) and
the GitHub repository name). Non-GHCR registries require the environment secrets
`REGISTRY_USERNAME` and `REGISTRY_PASSWORD`.

For a named staging release, dispatch the workflow with the full SHA of a commit
that already passed CI and an optional Open Container Initiative (OCI) compatible `staging-release` tag.
Automated runs can instead read `STAGING_RELEASE_IDENTIFIER` from repository
variables. Use tags for discovery. Deployment automation must download the `release-image.env` evidence artifact and inject its
`QUICKAPI_IMAGE=registry/repository@sha256:...` value into `.env.staging`. The
migration, seed, GeoLite initializer, preflight, and API services all pull that exact
digest. The staging Compose definition has no local build fallback.

The image carries OCI source, revision, version, and creation-time labels and a
BuildKit provenance/SBOM attestation. The workflow builds an unpublished single-platform OCI candidate once, scans its OS and Node packages, and blocks publication on every unexcepted critical finding (including unfixed findings), scanner failure, or incomplete evidence. HIGH and lower findings are retained for triage, not automatically blocked. Registry login and publication happen only after the shared gate passes. A build-time registry-copy helper imports the same OCI archive with attestations intact. Archive/report/policy hashes are rechecked before publication and registry tag digests must match the approved candidate. No rebuild occurs between scan and publication.

Release/failure artifacts include the complete vulnerability JSON/SARIF, gate decision, scanner identity/version, candidate digest and archive hash, SPDX SBOM, provenance, and the exception register. Reports do not hide unfixed vulnerabilities. [The exception policy](../security/container-vulnerability-exceptions.md) requires exact vulnerability/package/version/path/target/type scopes, review ownership, and UTC expiry. The register starts empty. Adding an exception requires explicit risk acceptance. A successful scan is release-time evidence, not a guarantee against future advisories. Recheck dependencies and base-image/tooling findings as advisories evolve.

`npm run release:check` builds and scans locally without registry credentials, publication, or GitHub runs. It requires Docker/buildx and downloads scanner/SBOM tooling containers. No app/npm dependency is added for scanning. CI additionally downloads the registry-copy helper. Local candidates, cache, and evidence are stored under ignored `.release-check/`. Each temporary extracted layout is removed after scanning settles, including failures. Use Docker Desktop's modern image store or a buildx docker-container builder if your engine does not support the OCI exporter. CI remains responsible for registry authentication/permissions and tag-policy validation.

## Staging Network and Startup Jobs

MySQL and Redis are attached only to the internal `private` network and have no
host-published ports. The API exposes port 4000 to its Docker networks but does
not publish it on the host. The ingress is the only public entry point. It must
terminate TLS, strip untrusted forwarding headers, connect through the named
external network, and proxy plain HTTP to port 4000. Consequently application
TLS is disabled while secure cookies remain enabled. The API health check probes
`/health`. Configure the ingress/orchestrator readiness probe to use `/ready`.

The `preflight` service loads and validates `.env.staging` and must finish successfully before the migration or GeoLite jobs can run. The seed job waits for migrations. Seeding and GeoLite initialization must finish before the API deployment. Targeted deployment automation must run `npm run staging:preflight` first as shown above.

The one-shot `migration` service uses the same immutable image and database
configuration as the API. It must complete successfully before API replacement.
The Compose dependency enforces this for a full `up`, while deployment tooling
must preserve the ordering for targeted updates. Never enable `DB_SYNC`.

The one-shot `geoip-init` service uses that same immutable API image and writes
validated GeoLite2 Country and City databases to `quickapi_geoip` before the API
starts. Run these commands to populate or update the staging volume.

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml run --rm geoip-init
docker compose --env-file .env.staging -f docker-compose.staging.yml up -d api
```

Set `MAXMIND_ACCOUNT_ID`, `MAXMIND_LICENSE_KEY`, and
`IP_LOCATION_DATA_DIR=/app/data/geoip` in `.env.staging`. Schedule updates according to the deployment owner’s freshness policy, then restart the API so its readers open the new files. A failed
download, archive extraction, or database validation exits nonzero and leaves
the last valid pair in place. The updater alone has read-write volume access.
The API keeps its mount read-only.

For local development, `npm run geoip:update` loads the repository `.env`
automatically. `MAXMIND_LICENSE_KEY` is required. `MAXMIND_ACCOUNT_ID` is
optional for the GeoLite download endpoint.

## Persistence, Sizing, Backups, and Rollback

- `quickapi_mysql_data` is the authoritative relational-data volume.
  `quickapi_redis_data` retains queues and rate-limit state. `quickapi_uploads`
  mounts the public-assets directory. It is not an implemented local upload-storage driver. `quickapi_geoip` is populated by the GeoIP update
  job, and `quickapi_tmp` is scratch space and is not backed up. R2 is the supported permanent-upload provider. See [Configuration](configuration.md). Durable email and storage jobs can be reconstructed from SQL. Before upgrading or restoring old Redis data, follow the [email queue migration and erasure procedure](reliability.md#email-queue-privacy-and-upgrades).
- The platform/database owner manages encrypted MySQL backups, restore tests,
  retention, and point-in-time recovery. The application owner manages R2/uploads
  retention and validates restored object/database consistency. The operations
  owner manages Redis backup policy when queued jobs must survive a total loss.
  Snapshot persistent volumes only with application-consistent tooling. Copying
  live volume files is not a valid backup.
- Start staging near the local baseline (API 0.5 CPU/512 MiB, MySQL 1 CPU/2 GiB
  with a 512 MiB buffer pool, Redis 0.25 CPU/256 MiB), then set platform-level
  requests and limits from measured latency, connection, queue, and memory data.
  Compose resource flags are intentionally omitted because enforcement differs
  between Docker Compose and orchestrators. Keep Node's heap below its container
  memory limit and size the database pool across all replicas below MySQL's
  connection ceiling.
- Before migration, take and verify a restorable database backup and record the
  current immutable image. Roll back application instances to that image only
  when migrations are backward compatible. Use a reviewed TypeORM revert only
  when its data effects are understood. Otherwise restore the backup during a
  maintenance window or deploy a forward-fix migration. A failed migration blocks rollout. Configure the hosting platform’s rollout policy to react to failed `/ready` probes. This repository does not implement deployment rollback automation. Do not delete or automatically roll back persistent volumes with the application.

### Audit Interval Totals Maintenance

The baseline creates `audit_interval_totals` directly. Fresh installations
need no backfill. Use this procedure only with complete audit history.

1. Pause and drain all audit writers. Confirm that `activity_audits.occurred_at`
   contains UTC timestamps and that the selected days have complete history.
   Resolve any legacy local timestamps separately before backfilling.
2. Run the backfill. Use the earliest complete UTC date and
   the day after the last event as the exclusive upper bound. For example,
   to rebuild December 2026 run

   ```sh
   npm run db:backfill:audit-interval-totals -- --from 2026-12-01 --until 2027-01-01
   ```

   The command reconciles and verifies each UTC day in a separate transaction.
   It replaces incorrect counts and removes stale intervals inside the range.
   Never select days with archived or partially retained source events.
   Earlier successful days remain committed on failure. Fix the cause and
   rerun the range while writers remain paused.

3. Compare the reported event count with the source count for the same range.
   Check that MySQL resolves the profile time zones used by administrators.
   Check the calendar and rolling metrics, then resume writes.

## Observability and Operations

Use these endpoints to distinguish process health from dependency failures.

| Endpoint   | Purpose                                               |
| ---------- | ----------------------------------------------------- |
| `/health`  | Process liveness check                                |
| `/ready`   | Aggregate readiness result for platform probes        |
| `/info`    | Protected application/runtime metadata (opt-in)       |
| `/system`  | Protected runtime and dependency diagnostics (opt-in) |
| `/metrics` | Protected Prometheus-formatted metrics (opt-in)       |

Use `/health` for process liveness and `/ready` for dependency readiness. Configure
scrapers with the enabled metrics flag and a non-user `X-Operations-Key` credential.
[Security](security.md#operational-access) defines flags, response codes, the
development bypass, and Swagger exposure. [Configuration](configuration.md)
describes environment sources. Restrict deployed operational surfaces at ingress.

The Prometheus registry collects default Node.js metrics and custom HTTP request counters/duration histograms when metrics are enabled.

Periodic operational monitoring checks, alert routing, and support-ticket automation are not implemented. Metrics expose HTTP and Node.js signals. They are not a backlog/expiry/contention monitoring system. Existing DLQ behaviour is described in [Reliability](reliability.md). The deferred scope is tracked in [the backlog](backlog.md).

## Reference-Data Preparation

The production application image includes `dist/database/seed.js` and its seed catalogues. The one-shot `seed` service runs it directly with Node after migrations. It does not start HTTP, Redis clients, workers, or scheduled jobs. MySQL uses its standard image. API creation waits for successful seeding. For subsequent releases, verify that both jobs ran with the new digest. To run them separately on a prepared staging network, use the same configuration as the API.

```bash
docker compose --env-file .env.staging -f docker-compose.staging.yml run --rm migration
docker compose --env-file .env.staging -f docker-compose.staging.yml run --rm seed
```

A seed failure blocks rollout and rolls back all seed groups. Fix the underlying error and rerun the same command. Do not delete database volumes. Existing reference records are preserved, except that missing baseline role permissions are restored. Review authorization catalogue changes accordingly. See [Setup](setup.md#start-dependencies-and-application) for repeat-run behaviour.
