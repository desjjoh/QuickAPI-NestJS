# Technical Backlog and Verified Gaps

[Documentation index](../README.md#documentation)

## Intermittent Production-Image Shutdown Timeout

The local production-image smoke test (`.github/scripts/ci-smoke.sh`) intermittently exceeded its 25-second final shutdown wait after sending `SIGTERM` to the API container, returning exit code `124`. The captured API log confirms receipt of `SIGTERM`, but does not establish which cleanup operation remained pending.

Migration, explicit seeding, repeated seeding, seed-failure exit codes, and API readiness checks passed before the timeout. A separate uninstrumented smoke run and a diagnostic run tracing Nest shutdown hooks completed successfully. The full E2E suite also passed. These passing runs do not resolve the intermittent failure, and there is no confirmed link to the seeding changes or to the separate Windows launcher termination issue.

**Open.** The [shutdown diagnostics](testing.md#shutdown-diagnostics) now retain per-hook timings, pending operations, resource counts, container state and database/Redis probe results. Reproduce the timeout and compare the last pending operation with a successful run of the same image. A delayed test fixture validates the tracer only. Identify the pending operation and verify cleanup completion before changing shutdown behaviour or the deadline. Keep the existing timeout and failure check intact. Do not treat receipt of a shutdown signal as successful cleanup. The smoke test checks shutdown before reverting the database baseline, so workers are stopped before schema teardown. That ordering change alone does not establish the cause of the earlier intermittent timeout.

## Deliberately Deferred

- Deployment access policy for enabled Swagger: `/docs` and `/docs-json` are not protected by the operations-key guards. Keep them disabled or restrict access at ingress. Do not assume the metrics/diagnostics credential also protects documentation.
- Operational backlog/expiry/failure/contention checks and alert delivery. The decision was to skip new automated monitoring actions. Existing logs and opt-in HTTP/Node metrics remain.
- Standardized DLQ events, support-ticket creation/linkage, and authorized operator retry workflows. Current terminal cleanup failures cannot be revived by simply retrying a Bull job.
- Provider/bucket-wide reconciliation for old or externally created objects outside the tracked upload registry. Current reconciliation covers tracked uploads and late writes to never-reused keys.
- Routine database cleanup. Define retention periods for old records and schedule cleanup in bounded batches. Verify that orphaned rows are safe to remove and preserve historical audit totals when archiving or removing events.
- Retention/purge policy for storage tombstones and terminal failure records. Do not remove ownership fences without proving late-write/reference safety.

## Environment-Owned Release Evidence

Before rollout, verify real-provider credentials and behaviour, ingress/proxy/CORS/cookies, backup restore, object/database consistency, pool/worker sizing, and outage recovery. CI uses disposable infrastructure and mocked delivery/storage boundaries. It does not prove these environment-specific conditions.

Record CI results, restore drills and incident ownership with each release.
