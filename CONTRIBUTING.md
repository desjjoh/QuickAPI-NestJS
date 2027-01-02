# Contributing

[Documentation index](README.md#documentation)

## Development Workflow

1. Follow [Setup](docs/setup.md) with isolated services. Run commands from the repository root.
2. Identify the owning [module and transaction policy](docs/architecture.md#adding-a-capability). Keep transport models in the API layer, business decisions in the domain and provider adapters in system modules.
3. Follow adjacent filenames such as `profile.controller.ts` and `user.service.ts`. Mirror source paths in `test/unit` or `test/integration` and use `*.spec.ts`. Place database-backed workflows under `test/e2e` as `*.e2e-spec.ts`.
4. Add regression cases for affected success and failure paths. For schema changes, review a new [forward migration](docs/setup.md#database-changes) against both fresh and retained data.
5. Update the affected contract, configuration example or operating procedure. Link significant decisions from the [decision index](docs/adr/README.md). Check inbound links after heading changes.

## Readability Conventions

Prettier owns indentation, wrapping, quotes, and trailing commas. Source-code
lint rules additionally separate class methods and logical statement groups.
Leave a blank line after declarations before executable work, after block-like
steps, and before returns/throws. Related declarations and class data fields may
remain grouped. Historical database migrations are excluded from the additional
spacing rules. Do not churn historical SQL for formatting.

Use `npm run lint:fix` and `npm run format` for TypeScript cleanup. Keep changes
behaviour-preserving: do not reorder side effects or rewrite conditions merely to
improve spacing. Add comments for intent and invariants (transaction ownership,
concurrency fences, retry safety, validation boundaries, and non-obvious limits),
not a line-by-line narration. Update comments when their assumptions change.
Keep the README short and link to focused guides for implementation contracts.

## Verification and Review

Run `npm run format:check`, `npm run lint` and `npm run typecheck` for focused checks. Run `npm run check` for the combined checks and build, then `npm run test:cov` for coverage. Follow [Testing](docs/testing.md) for disposable E2E and runtime image checks where relevant.

In the pull request, describe observable changes, migration or rollout constraints, checks performed and any remaining verification. Remove credentials and personal data from examples and diagnostics.
