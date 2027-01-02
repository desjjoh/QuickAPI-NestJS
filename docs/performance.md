# Performance and Measurement

[Documentation index](../README.md#documentation)

## Resource Boundaries

The following limits describe implementation behaviour. No measured throughput, latency target or replica capacity is established here.

| Workload          | Mechanism                                                                                                                                                                                                                  | What to measure                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Database requests | [TypeORM](../src/config/database.config.ts) forwards pool settings. [Schema defaults](../src/config/environment.schema.ts) allow 10 connections, wait for availability and set the driver queue limit to zero (unbounded). | Track connection use, wait time, slow queries and lock contention across replicas. Compare effective environment values with defaults. |
| Concurrent writes | [Keyed requests](adr/0002-database-backed-replay.md) hold a MySQL session lock through transaction processing. Administrative updates also check resource versions.                                                        | Separate same-key conflicts, stale versions and successful writes. Record pool saturation independently of query duration.             |
| Audit reporting   | [Audit queries](../src/modules/domain/audit/repositories/audit.repository.ts) can use interval totals maintained by writers.                                                                                               | Compare write cost and reporting latency across date ranges and event volumes. Verify totals against source events after the run.      |
| Avatar processing | The [image policy](../src/config/image-processing.config.ts) permits two active transforms and four queued per processor. Waiting work retains buffers.                                                                    | Vary input pixels and concurrent uploads. Track native and process memory, queue rejection and R2 latency separately.                  |
| Background work   | Dispatch and worker activity shares database and Redis resources with requests. External delivery can finish after the HTTP response.                                                                                      | Record oldest pending intent, retries, expiry and terminal failures alongside HTTP measurements. See [recovery](reliability.md).       |

## Measurement Procedure

This proposed comparison uses an isolated environment and synthetic data. Run commands from the repository root. Keep the same fixture set and resource limits between runs.

1. Record the commit, CPU, available memory, operating system, Node.js and service versions, replica count, pool settings, timeouts and network placement. Record row counts, date distribution and provider substitutes.
2. Set `METRICS_ENABLED=true`, restart and verify `/ready`. Check [operations access](security.md#operational-access). Development permits the route even when HTTP collection is disabled.
3. Warm up `GET /api/v1/public/library/startup` for 30 seconds. With a rate-controlled HTTP client such as k6, run one request per second for five minutes. Record client version, latency percentiles, status counts and completed requests. Repeat three times. Keep within the [route quotas](../src/config/throttle-policy.config.ts).
4. Repeat with a representative authorized report or mutation in a separate run. Record the route, payload size, credential scope, concurrency and key reuse pattern. Separate throttling, replay and fresh work. Increase one variable at a time.
5. Compare client timings with [Prometheus metrics](../src/config/metrics.config.ts) before and after each run. Inspect `http_requests_total` and `http_request_duration_ms` by `method`, `route` and `status`. The highest finite histogram bucket is 1,000 ms. Retain client timings for slower requests. Record queue drain time separately.

A local host sample can verify instrumentation before the timed run. Use `curl.exe` on Windows when required.

```bash
curl -fsS http://localhost:4000/api/v1/public/library/startup
curl -fsS http://localhost:4000/metrics
```

Keep reports with the tested revision. Exclude credentials, personal records and raw request bodies. A local reference read provides no evidence about write capacity or provider latency.
