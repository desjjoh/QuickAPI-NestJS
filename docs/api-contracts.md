# API Contracts

[Documentation index](../README.md#documentation)

Enabled Swagger is the endpoint/schema reference. This guide records cross-request guarantees clients must understand.

## Versioning and Discovery

The [API router](../src/modules/api/api.module.ts) mounts the [v1 audience modules](../src/modules/api/v1/v1.module.ts) under `/api/v1`. The [system controller](../src/modules/api/app/controllers/application.controller.ts) exposes unversioned probes and diagnostics. `APP_VERSION` labels the OpenAPI document independently of the URL version. With documentation enabled, inspect `/docs-json` for request models and declared responses.

## Avatar Uploads

`POST /api/v1/account/profile/avatar` accepts PNG, JPEG, and GIF uploads
within the existing byte and pixel limits. New uploads and replacements are
auto-oriented, center-cropped without stretching, and resized to exactly 256×256
(including enlargement). Only the resulting static WebP is stored, with
transparency preserved and actual output metadata. Animated GIFs use their first
frame. APNG is unsupported. Existing avatars are not rewritten. Transactional
avatar audits, idempotency, and cleanup apply to the transformed image. Processing does
not produce an additional audit event.

## Account Deletion and Historical Identity

Self-service and administrator deletion preserve the original user/profile IDs and set the account status to `deleted`. This status is the authoritative deletion state: neither display names nor `metadata.deleted_at` determine whether an account is deleted. The entity stores the nullable timestamp in metadata and exposes it in user responses as `metadata.deletedAt` (ISO 8601).

Names, birth date, bio, regional references, and historical metadata are retained. Audit references continue to identify the original user. The email is replaced by a unique random internal address under `users.invalid`, freeing the original email for a new account with a different user ID. Passwords, sessions, account challenges, MFA settings, registration records for the current email, roles, phone numbers, and mailing addresses are removed. Avatars are detached and their image records removed. Durable storage cleanup rechecks references and retries provider failures after commit. Normal user lists and ID/phone lookups exclude deleted accounts. Email lookup no longer finds a deleted account by its original email. Deleted accounts cannot authenticate or be reactivated through administration.

Soft deletion, avatar cleanup intent, and the success audit share a transaction. Pending durable email intents matching the user or current email are cancelled and their encrypted bodies removed. Provider delivery already in flight cannot be recalled. Historical Redis records require [separate cleanup](reliability.md#email-queue-privacy-and-upgrades).

Cached idempotency responses owned by, or directly representing, the user are erased without removing the duplicate-execution fence. An identical retry of an erased response returns `409` and does not execute again. Administrator deletion retries retain their original bodyless `204`. This is a historical retention policy, not anonymization or comprehensive privacy erasure. Access to retained personal data and any future erasure policy must be managed separately. Audits, logs, backups, and already-delivered emails have separate retention policies. This does not guarantee that they contain the original email or that it has been erased everywhere.

The baseline schema contains deletion metadata, and reference seeding supplies the dedicated deleted account status. Account deletion preserves identity records. Reverting the baseline destroys the entire schema and is only appropriate for disposable databases.

## Identity and Authentication Audit Snapshots

The account activity list and administration audit search return summary rows in the usual `{ data, meta }` envelope.

- `GET /api/v1/account/activity` returns `id`, `domain`, `event`, `occurredAt`, `ipAddress`, `browser`, `os`, and an `ipLocation` object with nullable `city` and `regionName`.
- `GET /api/v1/administration/audits` adds `actorId`, `actorType`, and `actorUser`. When an initiating user can be resolved, `actorUser` contains only their current `name`. Otherwise it is `null`.

`GET /api/v1/account/activity/:id` returns the Profile activity detail with `event`, `occurredAt` (ISO 8601), `ipAddress`, `browser`, `browserVersion`, `device`, `os`, `osVersion`, and an `ipLocation` object containing only `city`, `regionName`, `regionCode`, and `countryName`. IP, parsed client, and location values may be `null`. The caller must have the account activity read permission and must be the initiating user. Missing records and records outside the caller's activity history return the same `404`. Malformed IDs return `422`.

Administration audit detail and administration user activity responses include the full redacted event and a nullable `actorUser` with the current display fields `id`, `name`, `email`, `avatar` (`id`/`url`), and `status` (`key`/`label`). Tombstoned actors retain their ID and name with `status.key = deleted`, their current internal UUID email (`deleted-<uuid>@users.invalid`), and `avatar = null`. Existing audit permissions govern access to this display information. New audit snapshots can retain prior email addresses, including after deletion. Existing records keep their original redactions.

Audits retain the historical `actorType`/`actorId` independently of a nullable, non-eager foreign-key relationship to the initiating user. User/admin actors link when the user exists. Anonymous/service/system actors do not. Tombstoning preserves the link. Physical deletion sets only the relationship to null and never deletes the audit or historical actor ID. Display data is explicitly batch-loaded for the requested administration page after audit pagination, without eager user relations or per-event user queries. Missing historical users are not reconstructed automatically.

Entity events retain the loaded resource in `before` and `after`. Creation and removal use an empty object for the absent side. The `changes` object contains only changed paths. Embedded and one-to-one objects expand, many-to-one references use IDs, and collections use sorted IDs with `added_ids` and `removed_ids` in the diff. Changes to sensitive fields such as passwords and refresh tokens are visible as `[REDACTED]` without disclosing either value. Meaningful security events can still be recorded with an empty diff. Password-reset requests remain event-only records.

## Request Idempotency

Audit events emitted while an accepted keyed operation executes retain the original client key in nullable `idempotency_key`, exposed as `idempotencyKey` in audit responses. Requests without a key and historical events use null. Keys are not reconstructed from request IDs. Completed retries do not create another mutation audit. Keys are correlation identifiers, not globally unique audit IDs: interpret them alongside actor, route, event, and time. Use opaque random keys, never credentials or personal data. Audit retention/access rules apply independently of the 24-hour response replay retention. The baseline includes this nullable audit column.

Account profile personal-information, country, and timezone updates, plus avatar/phone/address creation, replacement, and removal accept an optional `Idempotency-Key`. The settings routes are `PATCH /api/v1/account/profile`, `PUT /api/v1/account/profile/country`, and `PUT /api/v1/account/profile/timezone`. Each retains its `200` response. A completed retry returns the original snapshot without reapplying an older setting over newer changes. The profile routes are `POST` and `DELETE /api/v1/account/profile/{avatar,phone,address}`. Generate a fresh key for each intended action, then keep the same key and payload (including `expected_version` where required and identical image bytes/client filename) for network retries. Keys must contain 1–128 printable, non-whitespace ASCII characters and no commas. Requests without a key execute without a replay record. Profile POST responses remain `201`, and profile DELETE responses remain `200`. Other opted-in operations returning `204` replay without a response body.

All profile mutations, including phone set/remove, require the account-update permission. Authentication and permission checks run before replay lookup. Losing permission prevents access to a previously cached response. `timezone_id` is the 16-character database ID returned by `GET /api/v1/public/library/timezones`, not the IANA `key`. Country and gender selections likewise use reference IDs. Malformed timezone IDs fail with `422` and leave profile state, audits, and replay records unchanged. Idempotency protects retries. It does not replace version checks for stale edits submitted with new keys.

Keys are scoped to the configured caller namespace, operation, and HTTP method/resource path. Existing operations default to the authenticated user. For 24 hours, identical retries return the original JSON body and HTTP status, even if the resource has since changed. Replaying a profile delete does not delete a subsequently recreated avatar or contact. A replayed profile response is a historical snapshot, not current profile/session/permission state. Fetch the current account when that distinction matters. A different payload using the same key returns `409 Conflict`. An overlapping request also returns `409` and can be retried with backoff after the first finishes. Authentication, permissions, CSRF protection, and rate limits still apply to retries. Validation and transaction failures roll back the claim so the action can be retried safely.

`@Idempotent('operation')` defaults to user scope. Missing, empty, or invalid authenticated user IDs return `401`, including unkeyed requests to that decorated route. There is no fallback to anonymous scope. Existing authentication guards still control route access.

Public replay requires an explicit `@Idempotent('operation', { scope: 'public' })` override. Its namespace is shared for that operation and route, including when a caller happens to be authenticated. Public records store `actor_id = NULL`, not a synthetic user. Audit actor identity is recorded independently through the existing audit context. Public keys must be unpredictable client-generated values and are not authorization credentials. Only opt in operations whose responses are safe for public replay. No production endpoint is currently opted into public replay, and security endpoints retain their credential/cookie replay prohibition. Requests without a key on a public-scoped operation execute normally without a replay record.

The MySQL implementation uses non-waiting connection-scoped advisory locks across API replicas and commits the action, audit events, and replay record together. Replay eligibility expires after 24 hours and retries do not extend expiry. Expired rows are swept hourly while the application is running, so physical removal can lag expiry. Backups have their own retention. After expiry a reused key is a new action. Browser deployments must allow `Idempotency-Key` in their CORS request headers.

Profile response snapshots include personal information (email, date of birth, contacts, and display/session metadata) already present in `UserDto`. They do not contain password hashes or access/refresh tokens. The store persists a request fingerprint, not the request payload or uploaded bytes, and hashes the raw client key into the scope identifier. Restrict table/backup access as for identity data, encrypt database storage and backups operationally, and include snapshots in retention/erasure procedures. Expiry is not immediate account-erasure cleanup. Never opt credential/token responses into this full-response store without a separate security and replay policy.

Administrator deletion accepts `Idempotency-Key`. `POST /api/v1/administration/users/:id/delete` replays bodyless `204` after the target has been deleted. The key includes the administrator and target route. A changed payload conflicts. Deletion, the success audit, and the replay record commit together. Avatar storage deletion is scheduled transactionally and executed asynchronously after commit. Current authentication and permissions are checked on every retry. If the administrator deletes their own account or loses the required permission, replay does not bypass that loss of access.

`GET /api/v1/administration/users` returns summaries in the `{ data, meta }` envelope. Each row contains `id`, `createdAt`, `version`, `identity.email`, `profile.name.first`, `profile.name.last`, and `profile.media.avatar` with only `url` or `null`. Each role and the account status contain only `key` and `label`. User detail returns the full administration user representation.

Administration user list and detail responses include `version`, backed by `users.administration_version`. `POST /api/v1/administration/users/:id/delete` requires a numeric `expected_version` and a controlled `reason_code`. Missing or invalid revisions fail validation with `422`. Stale revisions return `409` before mutation, audit, or storage cleanup. Deletion compares the current revision under a row lock. The revision tracks status and role writes through the shared user service. Profile edits and sign-in activity do not advance it. Ordinary account and authentication responses remain unchanged.

The baseline initializes administration revisions at 1. Apply all pending migrations before deploying. An identical completed keyed deletion retry replays the original bodyless 204 response. Changed payloads, including a changed expected_version under a completed key, conflict. A failed stale action leaves no replay claim, so a corrected request can retry. Current authentication and permissions still apply. Idempotency keys/request IDs are not substitutes for version checks. Deployment rollback must coordinate client contracts and older writer processes: old versions that do not maintain administration revisions cannot safely coexist with the new concurrency contract.

## Audit Metrics

`GET /api/v1/administration/metrics/audits` requires `search_audit`. Both
calendar and summary counts come from 15-minute UTC intervals.

- `startDate` and `endDate` include the local anniversary date through the
  full current date in the administrator's saved profile time zone. `counts`
  maps local dates to event counts and omits empty days.
- `totals.last7Days` and `totals.last30Days` use 168 and 720 hours.
  `totals.lastYear` uses the UTC anniversary, clamping February 29 to February 28.
  Each window includes the entire interval containing its start and the live
  interval. At 14:37 UTC, a cutoff at 14:37 includes events from 14:30 UTC.
  Calendar days and rolling windows can therefore have different totals.

## Account Management Summary

`GET /api/v1/administration/metrics/users` requires `read_users` and returns the account total, monthly account population, and MFA counts.

- `users.total` counts non-deleted accounts, matching the directory.
- `users.population` contains 12 `{ month, total }` entries from oldest to newest. Month keys use `YYYY-MM` in UTC. Completed months count accounts that existed immediately before the next month began. Months before any accounts existed return zero, and the current month uses `users.total`.
- `mfa.eligibleUsers` counts accounts with active status.
- `mfa.enabledUsers` counts MFA-enabled accounts within that population.

The portal divides the enabled count by the eligible count to display MFA adoption. When there are no eligible accounts, the percentage is unavailable.

## Email Availability

When email is disabled, requests that require sending mail return HTTP 503. Registration requests, registration resends and password reset requests check availability before looking up the address. Email verification and email-based multi-factor authentication (MFA) cannot issue new codes. Sign-in without an email challenge remains available. A required MFA challenge never falls back to password-only sign-in.

Security operations that include a notification, such as a password change, roll back if the notification cannot be recorded. See [delivery and expiry](reliability.md#identity-security-and-durable-email) for outstanding work.

## Authentication and Request Policy

For browser sign-in, keep the cookie jar across requests.

1. Call `GET /api/v1/security/csrf`. Let the browser retain the `HttpOnly` cookie and read `token` from the JSON response. The [issuance service](../src/modules/api/v1/security/services/security.service.ts) returns `iat` and `exp` in Unix seconds.
2. Send that token in `X-CSRF-Token` with the cookie on `POST /api/v1/authentication/sign-in` and other [CSRF-guarded](../src/common/guards/csrf.guard.ts) operations. The header carries the response token, while the cookie carries the secret.
3. Complete any required MFA challenge before using the access token. Serialize `POST /api/v1/authentication/refresh` calls across clients sharing a session. After a lost rotation response, follow [session recovery](reliability.md#identity-security-and-durable-email).

Authenticated routes use bearer access tokens and permission checks. Refresh and
security flows also use credentialed cookies and CSRF protection where declared.
See [Security](security.md#identity-and-authorization) for identity boundaries and
[Configuration](configuration.md) for cookie, CORS, and proxy settings.

Mutation responses are sent after the declared database transaction and lifecycle
complete. Failed participating writes roll back together. A timeout or disconnect
racing a commit can still leave a committed operation without a successful
response. Use the original idempotency key or reload state before another action.
See [transaction ownership](architecture.md#http-transaction-implementation) for
extension rules and buffered-response limitations.

Requests admitted by the throttler receive `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`. The reset value is the number of seconds remaining in the counter window.

Blocked requests return HTTP 429 with `Retry-After` in seconds. Use this delay before retrying. The quota headers may be absent on blocked responses. The JSON body contains `status` (429), `message` (`ThrottlerException: Too Many Requests`) and `timestamp` (Unix milliseconds).

See [rate limiting](security.md#rate-limiting) for shared Redis enforcement,
authentication quotas, and trusted-proxy requirements.

## Error Responses and Correlation

Unexpected failures return `500` with `message: "Internal server error"` and a
server-generated `requestId`. The same ID appears in `X-Request-ID` and sanitized
diagnostics. Client-supplied request IDs are not trusted or echoed as correlation
IDs. Known validation, authentication, authorization, conflict and timeout errors
retain their existing status/message. Ordinary client-error bodies remain unchanged.

Unreviewed server-side HTTP errors also hide their messages while retaining their
status. The explicitly reviewed storage-upload retry message remains a `503`.
Logs use allowlisted error types/codes, numeric upstream status and a hashed stack
frame fingerprint—not raw exception messages, stacks, SQL, parameters or provider
request/response payloads. Request summaries log route templates rather than query
strings or dynamic path values. Unknown-route responses do not echo request URLs.

Set `CORS_EXPOSED_HEADERS` to include `X-Request-ID` if browser clients need to read
the header. Server-error responses also include it in the JSON body.

## Request Deadlines

Ordinary requests use `REQUEST_TIMEOUT_MS` (default five seconds). Avatar uploads use a 90-second route deadline,
allowing multipart validation and the storage PUT's 60-second deadline.

A deadline returns `408` through the normal error pipeline without terminating
the process. It does not forcibly cancel in-flight promises or release a database
connection while work is using it. Shared application transactions check request
cancellation immediately before commit: work that expires before that check drains,
rolls back, then runs upload compensation and temporary-file cleanup. Disconnects
also cancel pending work. Rollback compensation is allowed to finish after the
deadline. Non-request worker transactions are unaffected.

The database commit itself cannot be cancelled atomically with the HTTP timer.
A deadline/disconnect racing an already-started commit can still leave a committed
operation without a successful response. Retry protected operations with their
original idempotency key. Otherwise reload current state before issuing a new
mutation. Infrastructure operations retain their own deadlines. An HTTP timeout
does not guarantee immediate resource reclamation.

## Reference Data

Portal startup uses `GET /api/v1/public/library/startup`. It returns `countries`, `genders`, and `timezones` as arrays in one response, with the same records and ordering as the individual endpoints. The request fails if any collection cannot be loaded.

Public form reference endpoints use `/api/v1/public/library/{countries,timezones,genders}`. The public API module owns the library controller, which composes the library and identity domains. Countries include region and phone/address validation metadata. Time zones have a generated record ID and a separate unique IANA `key`, plus display fields. The IANA key is not the database ID.
