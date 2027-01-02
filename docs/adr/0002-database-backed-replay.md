# ADR-0002 — Database-Backed Request Replay

[Documentation index](../../README.md#documentation) | [Decision index](README.md)

## Status

Retrospective. The implementation establishes the behaviour. The rationale and alternatives are inferred and await maintainer confirmation.

## Context

A client can lose the response after a successful mutation. Retrying can repeat side effects, while reading current state may return a later revision.

## Decision

For an eligible keyed request, acquire a non-blocking MySQL named lock on the scoped key. Check the fingerprint and persist the original JSON result and status with the mutation. Release the lock on the same connection. Unkeyed requests retain the transaction without replay. Security operations reject replay keys.

## Alternatives Considered

A process-local cache loses coordination across replicas. A separate Redis record would need a recovery protocol for failures between the SQL commit and cache update.

## Consequences

The lock consumes a pooled connection. Contention returns a conflict. Replay is limited to the retention window and stored results require privacy controls. Erased responses retain a conflict fence until expiry.

## Reconsideration Criteria

Revisit before changing database engines, adding independent writers across database servers or supporting streaming responses. Verify that all writers share the same locking scope.

## References

- [Interceptor](../../src/common/interceptors/idempotency.interceptor.ts)
- [Replay service](../../src/modules/system/idempotency/services/idempotency.service.ts)
- [Replay tests](../../test/e2e/idempotency/idempotency.e2e-spec.ts)
- [Client contract](../api-contracts.md#request-idempotency)
