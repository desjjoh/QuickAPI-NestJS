# ADR-0003 — Transactional Email Outbox

[Documentation index](../../README.md#documentation) | [Decision index](README.md)

## Status

Retrospective. The implementation establishes the behaviour. The rationale and alternatives are inferred and await maintainer confirmation.

## Context

A challenge may roll back after being issued. Queue availability and provider acceptance are outside the database transaction.

## Decision

Store the encrypted email intent with the security change in MySQL. A dispatcher submits a delivery identifier to BullMQ. The worker checks durable state and expiry before delivery. Later sweeps reconsider due work.

## Alternatives Considered

Sending inside the request could expose a rolled-back challenge. Enqueueing only after commit leaves a gap if the process exits before publication.

## Consequences

Redis loss need not erase pending intents. Provider acceptance followed by a failed acknowledgement can duplicate delivery. Replicas need shared key material, and expiry limits the recovery window.

## Reconsideration Criteria

Revisit when changing delivery providers, encryption key rotation or queue topology. Test cancellation, expiry, duplicate acceptance and recovery after lost queue state.

## References

- [Outbox service](../../src/modules/system/email/services/email-outbox.service.ts)
- [Dispatcher](../../src/modules/system/email/services/email-outbox-dispatcher.service.ts)
- [Delivery tests](../../test/e2e/authentication/security-delivery.e2e-spec.ts)
- [Recovery contract](../reliability.md#identity-security-and-durable-email)
