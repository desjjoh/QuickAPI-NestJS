# API contracts

[Documentation index](../README.md#documentation)

Enabled Swagger is the endpoint/schema reference. This guide records cross-request guarantees clients must understand.

## Avatar uploads

`POST /api/v1/account/profile/avatar` accepts PNG, JPEG, and GIF uploads
within the existing byte and pixel limits. New uploads and replacements are
auto-oriented, center-cropped without stretching, and resized to exactly 256×256
(including enlargement). Only the resulting static WebP is stored, with
transparency preserved and actual output metadata. Animated GIFs use their first
frame; APNG is unsupported. Existing avatars are not rewritten. Transactional
avatar audits, idempotency, and cleanup apply to the transformed image; processing does
not produce an additional audit event.

## Account deletion and historical identity

Self-service and administrator deletion preserve the original user/profile IDs and set the account status to `deleted`. This status is the authoritative deletion state: neither display names nor `metadata.deleted_at` determine whether an account is deleted. The entity stores the nullable timestamp in metadata and exposes it in user responses as `metadata.deletedAt` (ISO 8601).

Names, birth date, bio, regional references, and historical metadata are retained. Audit references continue to identify the original user. The email is replaced by a unique random internal address under `users.invalid`, freeing the original email for a new account with a different user ID. Passwords, sessions, account challenges, MFA settings, registration records for the current email, roles, phone numbers, and mailing addresses are removed. Avatars are detached and their image records removed; durable storage cleanup rechecks references and retries provider failures after commit. Normal user lists and ID/phone lookups exclude deleted accounts; email lookup no longer finds a deleted account by its original email. Deleted accounts cannot authenticate or be reactivated through administration.

Soft deletion, avatar cleanup intent, and the success audit share a transaction. Pending durable email intents matching the user or current email are cancelled and their encrypted bodies removed. Provider delivery already in flight cannot be recalled. Legacy payload-bearing BullMQ jobs are not covered by this cancellation; drain them before rollout as described in the technical backlog.

Cached idempotency responses owned by, or directly representing, the user are erased without removing the duplicate-execution fence. An identical retry of an erased response returns `409` and does not execute again. Administrator deletion retries retain their original bodyless `204`. This is a historical retention policy, not anonymization or comprehensive privacy erasure. Access to retained personal data and any future erasure policy must be managed separately. Audits, logs, backups, and already-delivered emails have separate retention policies; this does not guarantee that they contain the original email or that it has been erased everywhere.

The baseline schema contains deletion metadata, and reference seeding supplies the dedicated deleted account status. Account deletion preserves identity records; reverting the baseline destroys the entire schema and is only appropriate for disposable databases.

## Identity and authentication audit snapshots

The account activity list and administration audit search return summary rows in the usual `{ data, meta }` envelope.

- `GET /api/v1/account/activity` returns `id`, `domain`, `event`, `occurredAt`, `ipAddress`, `browser`, `os`, and an `ipLocation` object with nullable `city` and `regionName`.
- `GET /api/v1/administration/audits` adds `actorId`, `actorType`, and `actorUser`. When an initiating user can be resolved, `actorUser` contains only their current `name`. Otherwise it is `null`.

`GET /api/v1/account/activity/:id` returns the Profile activity detail with `event`, `occurredAt` (ISO 8601), `ipAddress`, `browser`, `browserVersion`, `device`, `os`, `osVersion`, and an `ipLocation` object containing only `city`, `regionName`, `regionCode`, and `countryName`. IP, parsed client, and location values may be `null`. The caller must have the account activity read permission and must be the initiating user. Missing records and records outside the caller's activity history return the same `404`. Malformed IDs return `422`.

Administration audit detail and administration user activity responses include the full redacted event and a nullable `actorUser` with the current display fields `id`, `name`, `email`, `avatar` (`id`/`url`), and `status` (`key`/`label`). Tombstoned actors retain their ID and name with `status.key = deleted`, their current internal UUID email (`deleted-<uuid>@users.invalid`), and `avatar = null`. Existing audit permissions govern access to this display information. Historical snapshot emails remain redacted.

Audits retain the historical `actorType`/`actorId` independently of a nullable, non-eager foreign-key relationship to the initiating user. User/admin actors link when the user exists; anonymous/service/system actors do not. Tombstoning preserves the link; physical deletion sets only the relationship to null and never deletes the audit or historical actor ID. Display data is explicitly batch-loaded for the requested administration page after audit pagination, without eager user relations or per-event user queries. Missing historical users are not reconstructed automatically.

Email values remain `[CHANGED]`; the diff indicates an email change without retaining either address. Passwords/hashes, OTPs, tokens, cookies, and MFA secrets are never persisted in audit snapshots. Explicitly type-checked security timestamps and MFA-enabled booleans are safe audit state, not secrets. Other mutation events retain changed fields rather than complete snapshots. Unchanged safe state is not a fabricated change: meaningful security events can still be recorded with an empty diff when timestamps collide. Password-reset requests are semantic events, not a fictitious persisted user flag.

## Request idempotency

Audit events emitted while an accepted keyed operation executes retain the original client key in nullable `idempotency_key`, exposed as `idempotencyKey` in audit responses. Requests without a key and historical events use null; keys are not reconstructed from request IDs. Completed retries do not create another mutation audit. Keys are correlation identifiers, not globally unique audit IDs: interpret them alongside actor, route, event, and time. Use opaque random keys, never credentials or personal data. Audit retention/access rules apply independently of the 24-hour response replay retention. The baseline includes this nullable audit column.

Account profile personal-information, country, and timezone updates, plus avatar/phone/address creation, replacement, and removal accept an optional `Idempotency-Key`. The settings routes are `PATCH /api/v1/account/profile`, `PUT /api/v1/account/profile/country`, and `PUT /api/v1/account/profile/timezone`; each retains its `200` response. A completed retry returns the original snapshot without reapplying an older setting over newer changes. The profile routes are `POST` and `DELETE /api/v1/account/profile/{avatar,phone,address}`. Generate a fresh key for each intended action, then keep the same key and payload (including `expected_version` where required and identical image bytes/client filename) for network retries. Keys must contain 1–128 printable, non-whitespace ASCII characters and no commas. Requests without a key execute without a replay record. Profile POST responses remain `201`, and profile DELETE responses remain `200`; other opted-in operations returning `204` replay without a response body.

All profile mutations, including phone set/remove, require the account-update permission. Authentication and permission checks run before replay lookup; losing permission prevents access to a previously cached response. `timezone_id` is the 16-character database ID returned by `GET /api/v1/public/library/timezones`, not the IANA `key`. Country and gender selections likewise use reference IDs. Malformed timezone IDs fail with `422` and leave profile state, audits, and replay records unchanged. Idempotency protects retries; it does not replace version checks for stale edits submitted with new keys.

Keys are scoped to the configured caller namespace, operation, and HTTP method/resource path. Existing operations default to the authenticated user. For 24 hours, identical retries return the original JSON body and HTTP status, even if the resource has since changed. Replaying a profile delete does not delete a subsequently recreated avatar or contact. A replayed profile response is a historical snapshot, not current profile/session/permission state; fetch the current account when that distinction matters. A different payload using the same key returns `409 Conflict`; an overlapping request also returns `409` and can be retried with backoff after the first finishes. Authentication, permissions, CSRF protection, and rate limits still apply to retries. Validation and transaction failures roll back the claim so the action can be retried safely.

`@Idempotent('operation')` defaults to user scope. Missing, empty, or invalid authenticated user IDs return `401`, including unkeyed requests to that decorated route; there is no fallback to anonymous scope. Existing authentication guards still control route access.

Public replay requires an explicit `@Idempotent('operation', { scope: 'public' })` override. Its namespace is shared for that operation and route, including when a caller happens to be authenticated. Public records store `actor_id = NULL`, not a synthetic user; audit actor identity is recorded independently through the existing audit context. Public keys must be unpredictable client-generated values and are not authorization credentials. Only opt in operations whose responses are safe for public replay. No production endpoint is currently opted into public replay, and security endpoints retain their credential/cookie replay prohibition. Requests without a key on a public-scoped operation execute normally without a replay record.

The MySQL implementation uses non-waiting connection-scoped advisory locks across API replicas and commits the action, audit events, and replay record together. Replay eligibility expires after 24 hours and retries do not extend expiry. Expired rows are swept hourly while the application is running, so physical removal can lag expiry; backups have their own retention. After expiry a reused key is a new action. Browser deployments must allow `Idempotency-Key` in their CORS request headers.

Profile response snapshots include personal information (email, date of birth, contacts, and display/session metadata) already present in `UserDto`. They do not contain password hashes or access/refresh tokens. The store persists a request fingerprint, not the request payload or uploaded bytes, and hashes the raw client key into the scope identifier. Restrict table/backup access as for identity data, encrypt database storage and backups operationally, and include snapshots in retention/erasure procedures. Expiry is not immediate account-erasure cleanup. Never opt credential/token responses into this full-response store without a separate security and replay policy.

Administrator user mutations also accept `Idempotency-Key`: `PATCH /api/v1/administration/users/:id` replays the original `200` user representation, and `POST /api/v1/administration/users/:id/delete` replays bodyless `204` after the target has been deleted. The key includes the administrator and target route; a changed reason/status/role payload conflicts. Update/deletion, the success audit, and the replay record commit together; avatar storage deletion is scheduled transactionally and executed asynchronously after commit. Current authentication and endpoint permissions are checked on every retry. If the administrator deletes their own account or loses the required permission, replay does not bypass that loss of access.

`GET /api/v1/administration/users` returns summaries in the `{ data, meta }` envelope. Each row contains `id`, `createdAt`, `version`, `identity.email`, `profile.name.first`, `profile.name.last`, and `profile.media.avatar` with only `url` or `null`. Each role and the account status contain only `key` and `label`. User detail and successful update responses return the full administration user representation.

Administration user list/detail/update responses include `version`, backed by `users.administration_version`. `PATCH /api/v1/administration/users/:id` and `POST /api/v1/administration/users/:id/delete` require a numeric `expected_version` and a controlled `reason_code`. Missing/invalid revisions fail validation with `422`; stale revisions return `409` before mutation, audit or storage cleanup. Reload and reconcile the user before sending a new action. Successful updates advance the revision exactly once, including accepted no-op actions, and revision changes roll back with failed mutations/audits. Delete compares the current revision under the existing row lock before cleanup. The revision tracks status/role administration, including other application status/role writes through the shared user service; profile edits and sign-in activity do not advance it. Ordinary account/authentication responses remain unchanged. Shared user writes cannot restore an old revision or save unrelated stale root status/role fields.

The baseline initializes administration revisions at 1. Apply all pending migrations before deploying. An identical completed keyed retry still replays the historical response (including its historical version) without checking that old revision against current state. Changed payloads, including a changed expected_version under a completed key, conflict. A failed stale action leaves no replay claim, so a corrected request can retry; current authentication and permissions still apply. Idempotency keys/request IDs are not substitutes for version checks. Administrator replay snapshots retain personal information under the retention/access policy above. Deployment rollback must coordinate client contracts and older writer processes: old versions that do not maintain administration revisions cannot safely coexist with the new concurrency contract.

## User Management summary

`GET /api/v1/administration/metrics/users` requires `read_users` and returns four groups of counts.

- `users.total` counts non-deleted accounts, matching the directory. `users.netLast30Days` and `users.netPrior30Days` each count account creations minus deletions in their respective windows. A deleted account contributes to creations at its original creation time and to deletions at its recorded deletion time.
- `sessions.active` uses the same rule as the account session list: active sessions with a stored refresh credential and an update time within the configured refresh cookie lifetime. `sessions.usersWithActiveSessions` counts distinct users in that set.
- `activity.last30Days` and `activity.prior30Days` count user-initiated audit events in the same two windows.
- `mfa.eligibleUsers` counts accounts with active status. `mfa.enabledUsers` counts MFA-enabled accounts within that population.

Each window spans exactly 30 days (720 hours). The recent window ends at the snapshot time and the prior window ends where the recent window starts. Each includes its start and excludes its end. The portal subtracts the prior count from the recent count for the user and activity comparisons and computes MFA adoption as a percentage.

## Authentication and request policy

Authenticated routes use bearer access tokens and permission checks. Refresh and
security flows also use credentialed cookies and CSRF protection where declared.
See [Security](security.md#identity-and-authorization) for identity boundaries and
[Configuration](configuration.md) for cookie, CORS, and proxy settings.

Mutation responses are sent after the declared database transaction and lifecycle
complete. Failed participating writes roll back together. A timeout or disconnect
racing a commit can still leave a committed operation without a successful
response; use the original idempotency key or reload state before another action.
See [transaction ownership](architecture.md#http-transaction-implementation) for
extension rules and buffered-response limitations.

When a policy is exceeded, the API responds with **HTTP 429** and:

- `Content-Type: application/json`;
- `Retry-After: <seconds>` indicating when the block expires;
- `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`
  headers; and
- the standard error body
  `{ "status": 429, "message": "ThrottlerException: Too Many Requests", "timestamp": <unix milliseconds> }`.

See [rate limiting](security.md#rate-limiting) for shared Redis enforcement,
authentication quotas, and trusted-proxy requirements.

## Error responses and correlation

Unexpected failures return `500` with `message: "Internal server error"` and a
server-generated `requestId`. The same ID appears in `X-Request-ID` and sanitized
diagnostics. Client-supplied request IDs are not trusted or echoed as correlation
IDs. Known validation, authentication, authorization, conflict and timeout errors
retain their existing status/message; ordinary client-error bodies remain unchanged.

Unreviewed server-side HTTP errors also hide their messages while retaining their
status. The explicitly reviewed storage-upload retry message remains a `503`.
Logs use allowlisted error types/codes, numeric upstream status and a hashed stack
frame fingerprint—not raw exception messages, stacks, SQL, parameters or provider
request/response payloads. Request summaries log route templates rather than query
strings or dynamic path values. Unknown-route responses do not echo request URLs.

Set `CORS_EXPOSED_HEADERS` to include `X-Request-ID` if browser clients need to read
the header. Server-error responses also include it in the JSON body.

## Request deadlines

Ordinary requests use `REQUEST_TIMEOUT_MS` (default five seconds). Avatar uploads use a 90-second route deadline,
allowing multipart validation and the storage PUT's 60-second deadline.

A deadline returns `408` through the normal error pipeline without terminating
the process. It does not forcibly cancel in-flight promises or release a database
connection while work is using it. Shared application transactions check request
cancellation immediately before commit: work that expires before that check drains,
rolls back, then runs upload compensation and temporary-file cleanup. Disconnects
also cancel pending work; rollback compensation is allowed to finish after the
deadline. Non-request worker transactions are unaffected.

The database commit itself cannot be cancelled atomically with the HTTP timer.
A deadline/disconnect racing an already-started commit can still leave a committed
operation without a successful response. Retry protected operations with their
original idempotency key; otherwise reload current state before issuing a new
mutation. Infrastructure operations retain their own deadlines; an HTTP timeout
does not guarantee immediate resource reclamation.

## Reference data

Portal startup uses `GET /api/v1/public/library/startup`. It returns `countries`, `genders`, and `timezones` as arrays in one response, with the same records and ordering as the individual endpoints. The request fails if any collection cannot be loaded.

Public form reference endpoints use `/api/v1/public/library/{countries,timezones,genders}`. The public API module owns the library controller, which composes the library and identity domains. Countries include region and phone/address validation metadata. Time zones have a generated record ID and a separate unique IANA `key`, plus display fields; the IANA key is not the database ID.
