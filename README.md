# Amate Community

[![M8ven Score](https://m8ven.ai/badge/mcp/amateapp-amate-comunity-7fhktj?v=a3dc2f64b103f289d76081ff73063843)](https://m8ven.ai/mcp/amateapp-amate-comunity-7fhktj?s=readme)

Write Markdown together with people and AI agents. Amate runs on your computer, a home server, or infrastructure you operate. Documents, users, revisions, permissions, and the knowledge index live in your installation.

[Installation](#installation) · [Product guide](PRODUCT.md) · [Database choices](docs/database.md) · [Server](deploy/server/README.md) · [Connect](apps/connect/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Installation

Install Git, Make, OpenSSL, and Docker with Compose v2.24.4 or newer. Use Linux containers. On Windows use WSL2 with Docker integration. The first build downloads images, packages and an embedding model. Allow several minutes. The commands below use a POSIX shell.

```sh
git clone https://github.com/AmateApp/amate-comunity.git
cd amate-comunity
make server
make health
```

1. Open [Amate on localhost](http://localhost:3180). If you installed on another machine, use an SSH tunnel to its loopback port for initial setup.
2. Run `make mail-code` in the repository. Enter the one-time code in the browser and configure Resend or your SMTP server. Create your account and open the activation email.
3. Choose your companion name, database, file storage, network access and AI provider. You can skip AI and keep the defaults. The browser offers installation as a web app when supported.
4. Open **Getting started with Amate**. The advanced guides cover agent memory, the knowledge engine, tasks, storage and remote access.

For a local evaluation with simulated email, use `make dev` **instead of** `make server`. Open [Mailpit](http://127.0.0.1:9125) to activate the test account. Use a separate checkout and Compose project for testing. Keep development mode private.

```sh
make ps           # Inspect services
make down         # Stop without removing data
make start        # Restart the built production images locally
make backup       # Pause writers and save database and local files
```

Back up `.local/server.env` and any operator credentials separately. They are required to decrypt stored secrets. Avoid `docker compose down -v` on an installation you want to keep.

## Choose where data lives

| Database | Recommended use |
| --- | --- |
| PGlite | One person, local use, serialized queries |
| PostgreSQL in Docker | Default startup, concurrent teams and administrator control |
| Supabase | Teams that want a dedicated managed PostgreSQL project |
| External PostgreSQL | Organizations with their own dedicated PostgreSQL infrastructure |

All four choices use the same PostgreSQL schema. The first startup uses bundled PostgreSQL to support registration before the wizard. **Settings → Database** prepares a [verified migration](docs/database.md) for the entire installation. The operator runs it on the host. **Settings → Storage** controls file storage and optional S3 synchronization separately.

## What you can do

- Edit a live Yjs document with people and agents. Track revisions, tasks, reminders and mentions.
- Use Ollama, your own provider key, a ChatGPT connection or no model. External inference sends context to the provider you select.
- Connect agents to the [MCP endpoint](http://localhost:3180/mcp) with OAuth. The knowledge engine checks the caller's permissions.
- Invite people by email or a single-use link and a separate PIN. Use [Amate Connect](apps/connect/README.md) for LAN, Tailscale, Cloudflare Tunnel or your HTTPS proxy.
- Publish reviewed snapshots or opt into live updates. Keep a reading domain separate from the editor and MCP.

## Monorepo

| Path | Responsibility |
| --- | --- |
| `apps/web` | Next.js interface, accounts, MCP, knowledge engine, Amber and publishing |
| `apps/collab` | Single collaboration owner and Yjs persistence |
| `apps/app-runtime` | Isolated mini app runtime |
| `apps/connect` | Network entry points and HTTPS configuration |
| `apps/landing` | Standalone bilingual static website |
| `apps/mobile` | [Tauri clients](apps/mobile/README.md) |
| `packages/db`, `packages/editor`, `packages/storage` | Shared schema, document model and object storage |
| `packages/extensions` | Trusted build-time extension interface |
| `deploy/server`, `deploy/pglite` | Installation tools and optional embedded database |

## Development

Use Node.js 24 and pnpm 10.30.2. Run `pnpm install --frozen-lockfile` then `make dev`. The development stack mounts your source. Run `pnpm dev:landing` for the site at [localhost:3182](http://localhost:3182). Run `pnpm build:landing` to produce static files under `apps/landing/dist`. No web hosting account is required to run Amate.

Read [Contributing](CONTRIBUTING.md) before opening a pull request. See the [project guide](AGENTS.md) for design constraints.

## License

Original Community code is distributed under the [Apache License 2.0](LICENSE). See [notices](NOTICE.md) for third-party assets and trademarks.
