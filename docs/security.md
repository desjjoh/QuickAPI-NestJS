# Security

[Documentation index](../README.md#documentation)

## Identity and Authorization

The identity layer separates credentials, browser request checks and authorization.

- Local credential validation for sign-in
- JSON Web Token (JWT) access-token strategy
- Refresh-token strategy
- HTTP-only refresh-token cookie handling
- Cross-site request forgery (CSRF) token issuance and guard support
- Permission decorators and permission guard enforcement
- Platform-admin decorator support for administrative endpoints

The account and administration APIs rely on the same shared identity/domain layer, keeping HTTP concerns in controllers, application decisions in domain services, and persistence in repositories.

Authentication also includes multi-factor authentication (MFA), verification and password reset challenges, session revocation,
and account tombstones. Deletion state comes from the dedicated account status,
never a display name or email. Administration requires the declared permissions.
A public role catalogue does not grant authority. See [account and audit contracts](api-contracts.md#account-deletion-and-historical-identity).

Access tokens and cookie/CSRF credentials have different responsibilities. The refresh and CSRF cookies both use `HttpOnly`. Match cookie scope,
SameSite, secure flags, and lifetime to the actual browser/API topology. Security
operations reject idempotency keys and stage cookie changes until commit. Ordinary
replay never grants permission to bypass current authorization.

The [issuer](../src/modules/api/v1/security/services/security.service.ts) stores the random value in the cookie. The [token service](../src/modules/system/tokens/services/token.service.ts) derives the JSON token using HMAC-SHA-256. Clients send that token in `X-CSRF-Token` and let the browser manage the cookie. See the [sign-in sequence](api-contracts.md#authentication-and-request-policy) and [cookie configuration](../src/config/cookie.config.ts).

The [user write grant migration](../src/database/migrations/1798898400000-retire-user-write-grants.ts)
removes `create_users` and `update_users` from Administrator. The API no longer
defines either permission. Existing custom assignments retain their permission
records. Reverting the migration leaves the revocation in place to avoid
granting access that may never have existed. If rollback requires the previous
Administrator defaults, review and run the previous release's seeders explicitly.

## Browser and Proxy Boundaries

Use HTTPS publicly and secure cookies in HTTPS environments. Configure explicit
credentialed browser origins and retain `Idempotency-Key` and `X-CSRF-Token` in
allowed request headers. CORS controls browser access, not endpoint authorization.
See [Configuration](configuration.md) for the maintained environment examples.

Client identity is taken from Express `req.ip`. By default `TRUST_PROXY` is
empty and forwarded headers are ignored. In production, set `TRUST_PROXY` to a
comma-separated allowlist of the IP addresses or CIDR ranges from which the API
actually receives load-balancer connections. Configure the load balancer as follows.

1. Connect from an address in that allowlist.
2. Remove any client-supplied `X-Forwarded-For` header.
3. Write `X-Forwarded-For` as the original client address followed by any
   trusted proxy hops.

Do not configure `TRUST_PROXY=true`, `0.0.0.0/0`, or `::/0`, and do not expose
an alternate network path directly to the API. Requests from peers outside the
allowlist are identified by their socket address, so a forged forwarded header
cannot create a fresh rate-limit identity.

## Rate Limiting

The deployment owner enforces [aggregate limits at ingress](deployment.md#aggregate-rate-limiting). QuickAPI enforces quotas per handler. Requests rejected before the NestJS guard do not consume a handler quota.

The [Redis storage adapter](../src/common/throttling/redis-throttler.storage.ts) shares counters across API replicas. Each client IP and handler has a separate counter. The first request starts a fixed window. Exceeding the limit starts a block for the configured window duration. Requests during the block leave its deadline unchanged. A Redis error propagates without granting a local quota.

The [route policies](../src/config/throttle-policy.config.ts) allow five sign-in attempts, three registration requests, two registration resends, three password reset requests and five one-time password (OTP) confirmations per minute, each on its own handler. [Audit search and detail](../src/modules/api/v1/administration/controllers/audit.controller.ts) each allow 60 requests per minute. Requests for different audit IDs share the detail counter.

See [throttling settings](configuration.md#throttling-settings) for precedence and [API contracts](api-contracts.md#authentication-and-request-policy) for retry behaviour.

## Operational Access

`/health` and `/ready` are unauthenticated platform probes with limited responses.
Outside development, metrics and detailed diagnostics require their respective
enabled flags and the deployment-only `X-Operations-Key` credential. Disabled
surfaces return 404. Absent/invalid credentials return 401. The credential is not
an end-user access token and must not be sent to a browser client.

Development guards bypass the enabled/key checks. Never expose a development
instance publicly. Swagger is mounted only when `DOCUMENTATION_ENABLED=true`.
`/docs` and `/docs-json` are not protected by the operations guards. Disable them
or restrict them at ingress. [Swagger UI](../src/config/docs.config.ts) persists authorization. Avoid entering credentials in shared browser profiles. Deployment restrictions are described in
[Deployment](deployment.md#staging-compose-contract).

## Sensitive Data and Failure Handling

Unexpected errors return a generic message with a server-generated request ID.
Diagnostics allowlist safe error classifications rather than raw SQL, parameters,
credentials, or provider payloads. See [error responses](api-contracts.md#error-responses-and-correlation).

Entity audit snapshots mask credential fields marked with `@Exclude()`. Mark new secrets before auditing an entity. New records can retain original emails, dates of birth, phone numbers and addresses after account deletion. Both administration audit detail and administration user activity permissions can grant access to these snapshots. Replay snapshots can contain personal
data and follow their own retention/access policy. See [API contracts](api-contracts.md)
for exact response, audit, and replay behaviour, and [Reliability](reliability.md)
for encrypted email intents, cleanup records, dead-letter queue privacy, and recovery limits.

## Dependency and Image Security

Base CI's `npm run security:audit` checks production and full dependency trees.
Unexcepted critical production findings, invalid evidence, and audit failures block
approval. High and lower production findings remain reported. Development-only
findings are reported separately. Base CI scans the production smoke image with Trivy.
The release workflow scans its own candidate again before publication. Both use
the same policy for OS and application packages. Unexcepted critical findings
block approval even without a fix. Scanner errors, mismatched image identities,
incomplete coverage and invalid exceptions also block approval.

Exact scope, reviewer ownership, expiry, and evidence requirements live in the
[dependency policy](../security/dependency-audit-exceptions.md) and
[container policy](../security/container-vulnerability-exceptions.md). Their JSON
registers are the authoritative exceptions. This guide does not duplicate them.
Exceptions require explicit risk acceptance. Audits and scans do not update packages.

See [Testing](testing.md#dependency-security-in-base-ci) for gate checks and
[Deployment](deployment.md#release-images-and-supply-chain-evidence) for exact-image
qualification and publication. A passing scan is time-specific evidence, not a
permanent security or deployment guarantee.

## Deployment Responsibilities

The deployment owner supplies secrets, ingress restrictions, trusted proxy ranges,
provider permissions, backup/retention policy, and recovery evidence. Local tests
use fake external providers. Outstanding application and environment-owned work is
tracked in [Backlog](backlog.md). Neither tests nor this guide constitute an
independent security assessment.
