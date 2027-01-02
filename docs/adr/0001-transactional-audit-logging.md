# ADR-0001 — Transactional Audit Logging

[Documentation index](../../README.md#documentation) | [Decision index](README.md)

## Status

Retrospective. The implementation establishes the behaviour. The rationale and alternatives are inferred and await maintainer confirmation.

## Context

A request can change several records and produce a success event. A later failure could leave history inconsistent with the account state.

## Decision

Route policies establish a transaction. Participating services use the same manager for the mutation, audit snapshots and aggregate updates. Security operations defer cookie changes until commit. Rejected one-time password attempts persist separately after rollback.

## Alternatives Considered

An independent audit write could survive a failed mutation. Publishing after commit would need durable recovery for the interval between commit and publication.

## Consequences

An audit failure can abort the business change. Snapshot reads and aggregate updates extend lock duration. External effects still need compensation or a durable intent.

## Reconsideration Criteria

Revisit if audit storage moves outside MySQL or measured contention requires asynchronous aggregation. Preserve rollback and historical identity semantics.

## References

- [Transaction lifecycle](../../src/common/helpers/transaction.helper.ts)
- [Transaction tests](../../test/e2e/transactions/transactions.e2e-spec.ts)
- [Interval consistency tests](../../test/e2e/audit/interval-totals.e2e-spec.ts)
- [Persistence invariants](../architecture.md#persistence-and-audit-invariants)
