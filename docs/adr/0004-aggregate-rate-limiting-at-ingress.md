# ADR-0004 — Aggregate Rate Limiting at Ingress

[Documentation index](../../README.md#documentation) | [Decision index](README.md)

## Status

Accepted on 2 January 2027 for QuickAPI-NestJS.

## Context

A client can stay within each route quota while generating substantial traffic across the API. For example, audit search and audit detail have separate counters. The global NestJS guard applies to matched handlers, so requests rejected by earlier middleware never reach it.

The deployment controls the public entry point, proxy chain and available capacity. The application knows which operations require tighter limits, such as sign-in and verification.

## Decision

The deployment owner enforces aggregate request limits across public routes at the reverse proxy, API gateway or equivalent ingress. The owner selects the client identifier, sustained rate and burst allowance for the deployment.

QuickAPI-NestJS enforces operation-specific quotas through the NestJS guard and Redis. The global settings supply a per-handler fallback. The application does not add a second, cross-route counter or reactivate the archived Express middleware.

## Alternatives Considered

- **Route limits alone** leave combined traffic unconstrained as the number of handlers grows.
- **Process-local middleware** counts requests early but gives each replica an independent budget. Restarting a replica resets its counters.
- **Redis-backed aggregate middleware** could coordinate replicas without an external gateway. It would add a Redis evaluation for requests that also reach the guard, and the application would already have accepted the connection.

## Consequences

Ingress can reject excess traffic before it reaches Node.js. Deployment owners can account for shared public IPs and normal bursts without changing policies for individual operations.

A deployment that exposes the API directly has no aggregate ceiling from QuickAPI. The staging Compose definition connects to an external ingress network but does not provision a limiter. Operators need ingress telemetry to distinguish upstream rejections from application throttling. An overly restrictive shared quota can also block unrelated operations such as session refresh.

## Reconsideration Criteria

Revisit this boundary if a supported deployment must expose the API without a capable ingress, or if measurements show that a cross-route quota requires application identity unavailable at ingress.

## References

- [Ingress configuration and verification](../deployment.md#aggregate-rate-limiting)
- [Staging network](../../docker-compose.staging.yml)
- [Global guard registration](../../src/modules/app.module.ts)
- [Operation policies](../../src/config/throttle-policy.config.ts)
- [Shared counter storage](../../src/common/throttling/redis-throttler.storage.ts)
