# QuickAPI-NestJS

QuickAPI-NestJS is the NestJS backend in the QuickAPI family of [QuickReference](https://github.com/desjjoh) projects. It provides account and administration APIs for [QuickFE-Vue3](https://github.com/desjjoh/QuickFE-Vue3) and serves as a reference for coordinating database writes, audit history and external services when requests overlap or fail.

## Technology Stack

| Category              | Technologies                           |
| --------------------- | -------------------------------------- |
| Language and runtime  | TypeScript, Node.js                    |
| HTTP and validation   | NestJS, Express, Zod, class-validator  |
| Persistence           | MySQL, TypeORM                         |
| Background processing | Redis, BullMQ                          |
| Media and delivery    | Sharp, Cloudflare R2, Postmark         |
| Operations            | OpenAPI, Swagger UI, Prometheus        |
| Testing               | Jest, Supertest, Node.js test runner   |
| Build and release     | Docker, Docker Compose, GitHub Actions |

## Features

- Register accounts, verify email, reset passwords and manage multi-factor authentication (MFA) and sessions.
- Update profiles, process avatars and load shared reference data.
- Administer users, revoke sessions and review permission-scoped activity, audit history and aggregate metrics.
- Reject stale administrative changes, replay eligible mutations and recover pending email and storage work.
- Probe service readiness and optionally expose HTTP metrics, diagnostics and API documentation.

## Architecture

[API modules](src/modules/api) apply route policies and coordinate [domain services](src/modules/domain). Repositories use the transaction manager supplied by the service. MySQL stores application state, success audits and durable work records. [System modules](src/modules/system) connect workers to Redis and external providers. A committed change can therefore be visible before its email arrives or an obsolete object is removed.

QuickAPI enforces per-handler quotas through Redis. The deployment owner configures [aggregate rate limits at ingress](docs/deployment.md#aggregate-rate-limiting). See [Architecture](docs/architecture.md) for request processing and transaction boundaries.

## API Overview

| Responsibility                          | Example request                       |
| --------------------------------------- | ------------------------------------- |
| Public reference data                   | `GET /api/v1/public/library/startup`  |
| Authentication                          | `POST /api/v1/authentication/sign-in` |
| Cross-site request forgery (CSRF) token | `GET /api/v1/security/csrf`           |
| Account sessions                        | `GET /api/v1/account/sessions`        |
| Administration                          | `GET /api/v1/administration/users`    |

Set `DOCUMENTATION_ENABLED=true` and restart for Swagger UI at `/docs` and OpenAPI JSON at `/docs-json`. Restrict access at ingress. The operations credential does not protect these routes.

## Getting Started

Use Node.js 22, npm, Docker Engine, Compose v2 and `tar`. From the repository root, run `npm ci` and copy [.env.example](.env.example) to a new `.env`. Follow [host configuration](docs/configuration.md#host-development) to select development mode, generate secrets and configure R2 and a MaxMind download key. Postmark is disabled by default. [Email-dependent operations](docs/api-contracts.md#email-availability), including registration, require it outside mocked tests.

For a fresh development database, start MySQL and Redis, prepare the schema and reference data, then download GeoLite2 and start the API.

```bash
docker compose up -d --wait mysql redis
npm run migration:run
npm run db:seed
npm run geoip:update
npm run start:dev
```

Open [readiness](http://localhost:4000/ready) and expect HTTP 200 with `ready: true`. See [Setup](docs/setup.md) for troubleshooting and shutdown.

## Documentation

| Document                                        | Contents                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| [Setup](docs/setup.md)                          | Local services, migrations, seeding and troubleshooting             |
| [Architecture](docs/architecture.md)            | Lifecycle, module boundaries and extension rules                    |
| [Architecture Decisions](docs/adr/README.md)    | Transaction, replay, delivery and rate-limiting decisions           |
| [Configuration](docs/configuration.md)          | Validation, providers and environment selection                     |
| [API Contracts](docs/api-contracts.md)          | Client workflows, concurrency and errors                            |
| [Image Processing](docs/image-processing.md)    | Transform options and resource limits                               |
| [Reliability and Recovery](docs/reliability.md) | Email, object storage and reconciliation                            |
| [Security](docs/security.md)                    | Trust boundaries, credentials and dependency policies               |
| [Testing](docs/testing.md)                      | Test isolation, regression coverage and continuous integration (CI) |
| [Performance](docs/performance.md)              | Resource limits and measurement procedure                           |
| [Deployment](docs/deployment.md)                | Release images, staging, backup and rollback                        |
| [Backlog](docs/backlog.md)                      | Implementation gaps and operational constraints                     |
| [Contributing](CONTRIBUTING.md)                 | Development conventions and change verification                     |

## Testing

Run these [package scripts](package.json) from the repository root after `npm ci`.

| Command                  | Scope                                                                      |
| ------------------------ | -------------------------------------------------------------------------- |
| `npm run check`          | Formatting, lint, types, tooling tests, unit and integration suites, build |
| `npm run test:cov`       | Jest coverage thresholds for the default suites                            |
| `npm run test:e2e:local` | End-to-end (E2E) HTTP tests with disposable MySQL and Redis under Docker   |

Read [test isolation requirements](docs/testing.md#disposable-e2e-infrastructure) before E2E execution. The suite resets its database and substitutes external providers.

## Known Limitations

The migration baseline requires a fresh schema. Delivery retries can duplicate email, and storage reconciliation covers tracked objects. An intermittent container shutdown timeout remains unresolved. See [Backlog](docs/backlog.md) for operational impact and deferred work.

## License

[MIT License](LICENSE)
