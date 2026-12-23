# Contributing to Amate

We welcome small fixes, documentation, accessibility work, translations, tests, new connectors and improvements to local installation. The same review process applies to maintainers and first-time contributors.

## Before writing code

1. Check existing issues and pull requests. Use a public issue for bugs and proposals. Report vulnerabilities through [private reporting](SECURITY.md).
2. Discuss changes to the database, editor schema, permissions, MCP contracts or installation flow before implementation. Include compatibility, alternatives and rollback.
3. Fork the repository. Create a focused branch from the latest `main`. Use synthetic data. Keep `.local`, secrets, exports, private extensions and real user documents out of Git.

## Documentation

Start with the [product reference](PRODUCT.md) for behavior and the [server](deploy/server/README.md) and [network](apps/connect/README.md) guides for operator instructions. Keep one authoritative procedure per topic. Update links when moving files and remove instructions for retired workflows.

## Develop and test

Use Node 24, pnpm 10.30.2, Git, OpenSSL, Make and Docker Compose. From a clean checkout run `pnpm install --frozen-lockfile` and `make dev`. Open http://localhost:3180 and http://127.0.0.1:9125. Use `make down` to stop.

- Keep TypeScript types explicit at service boundaries. Prefer existing components, design tokens and shadcn controls. Localize changes in English and Spanish. Check keyboard operation, narrow screens and both color themes.
- Treat Yjs as canonical. Persist before broadcasting, retain idempotency keys, coordinate all writers through the active collaboration owner and recheck permissions for every operation. Test denied cases, private memory, cross-workspace isolation and retries.
- Add forward migrations and recovery instructions. Never edit an applied migration. Check new installs and upgrades. Keep provider credentials in the operator environment.
- Add a regression test. Update documentation and commands when behavior changes. Explain new dependencies and their licenses. Keep generated build artifacts out of source control.

Run the same checks as CI. Unset database environment variables for the isolated integration suite. It starts disposable PostgreSQL on loopback port 55433.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm test:integration
make check
pnpm build:landing
KNOWLEDGE_EMBEDDINGS=off pnpm build:web
```

For UI changes also exercise the affected path in a browser. The optional Playwright suite uses `playwright.local.config.ts`. Include steps and observations in your pull request.

## Pull requests and merging

Use English for documentation, code identifiers, comments, developer messages, test descriptions, commits and pull requests. Preserve translated UI copy, localized onboarding content, language-specific test fixtures and stable public identifiers. Use a short imperative subject, for example `Preserve document revisions during database migration`. Describe the user problem, implementation, test evidence, migration impact and recovery steps. Attach redacted screenshots for visual changes. Disclose generated code that needs special review. You remain responsible for the contribution.

GitHub protects `main`. Submit a pull request, pass **Verify Community** on an up-to-date branch, obtain one independent approval, and resolve all review threads. New code invalidates previous approvals. Squash merging keeps history linear. Force pushes and branch deletion are blocked. English, design quality and test coverage are checked by reviewers.

Contributions are submitted under Apache-2.0. Only contribute material you have the right to distribute. Follow the [Code of Conduct](CODE_OF_CONDUCT.md).
