# Working on Amate Community

Read README.md and CONTRIBUTING.md. Write project documentation, code identifiers, comments, developer tools, tests, commits and pull requests in English. Preserve localized content, multilingual test data and published protocol identifiers. Keep user-facing changes localized in English and Spanish. Use the assets and design tokens in brand/amate and the @amate package namespace.

The page tree is the main workspace. Settings holds the member's companion and agent configuration. Private memory is scoped to one member. Knowledge search and MCP must enforce the same effective roles and share boundaries as the editor. Never publish new descendants automatically.

apps/collab owns the live Y.Doc. Serialize browser and agent writes with the same mutex. Preserve operation IDs and revisions, persist before broadcasting, and keep a single owner. Keep editor conversion in packages/editor, shared permission code and migrations in packages/db. The database provider applies to the entire installation.

Use make dev and localhost:3180 for development. Keep tests in isolated databases. Never use a live server for automatic tests or publish a deployment as part of a commit. The static site in apps/landing deploys independently. Do not include credentials, customer data or proprietary extensions in Community.
