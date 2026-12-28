# Amate Server

Amate Server runs the web interface, API, MCP, collaborative editor and mini app runtime on a machine you manage. A Mac mini, Docker-capable NAS, VPS or company server can host it. Local state lives in Docker volumes. You can move the database and separately synchronize files to your own S3 bucket.

[Installation](#installation) · [Email](#email) · [Database choices](../../docs/database.md) · [File storage](storage.md) · [Connect](../../apps/connect/README.md) · [Recovery](#backup-and-recovery)

## Installation

Use a POSIX shell, Git, Make, OpenSSL and Docker with Compose v2.24.4 or later. Allow about 8 GiB of memory for Docker and disk space for images, data and backups. The initial build downloads dependencies and the search model. Docker supplies Node.js and pnpm.

Run these commands from the repository root.

```sh
make server
make health
```

On a headless machine, forward the two loopback ports over SSH. Run this command on your workstation and leave the session open during activation.

```sh
ssh -N -L 3180:127.0.0.1:3180 -L 3181:127.0.0.1:3181 user@server
```

1. Open [Amate on localhost](http://localhost:3180) and [configure production email](#email).
2. Register and open the activation link. Choose your companion's name. The editor, search and MCP work without a chat model.
3. Review the [database](../../docs/database.md), [file storage](storage.md), network and inference settings. The first startup uses bundled PostgreSQL. Local files and access from this computer are the defaults.
4. Choose **Install Amate** to open the browser prompt or device instructions, or continue in the browser. The installed shortcut still needs the server.
5. Open **Getting started with a·mate → Advanced configuration**. Start with the architecture diagram. The knowledge engine and persistent agent guides share a weekly review exercise.

For a local MCP client, copy `http://localhost:3180/mcp` from **Settings → Agents**. For other machines, configure [Amate Connect](../../apps/connect/README.md) after activating the first account. See [local network setup](../../apps/connect/README.md#local-network) for home use.

## Email

One provider handles account activation, invitations, password recovery and notifications for the installation. Set `AMATE_MODE` in `.local/server.env`. Queued messages retain the mode in which they were created.

| Mode | Startup | Mail delivery |
| --- | --- | --- |
| `production` (default) | `make server` or `make start` | Your Resend account or SMTP service |
| `development` | `make dev` or `AMATE_MODE=development make start` with existing images | [Local Mailpit](http://127.0.0.1:9125) only |

### Production setup

The first account needs an activation email. On the [mail setup page](http://localhost:3180/setup/mail), choose a provider and run `make mail-code` in the server terminal. Each single-use code expires after ten minutes and invalidates the previous one. An administrator can revisit **Settings → Mail server** to change delivery for every workspace.

- **Resend** requires an authorized sender and a [Resend API key](https://resend.com/docs/dashboard/api-keys/introduction) with sending permission.
- **SMTP** requires a hostname, port and [TLS mode](https://nodemailer.com/smtp). Use port 587 for STARTTLS or 465 for direct TLS unless your provider specifies otherwise. Supply a username and password if required.

Enter the sender and a test recipient. Choose **Send test and save**. Check the inbox and spam folder. If the provider rejects the message, Amate retains the previous settings. Retry while the code remains valid. Amate encrypts saved credentials in the database. Preserve `BETTER_AUTH_SECRET` when restoring backups.

### Environment overrides

Alternatively, put one of these configurations in `.local/server.env`, replacing the placeholders. Repeat your startup command. Valid environment settings take precedence and disable the form. Removing them restores the previous saved configuration.

```dotenv
AMATE_MAIL_PROVIDER=resend
MAIL_FROM=amate@example.org
RESEND_API_KEY=re_REPLACE_ME
```

```dotenv
AMATE_MAIL_PROVIDER=smtp
MAIL_FROM=amate@example.org
SMTP_URL=smtp://USER:PASSWORD@smtp.example.org:587
```

Use `smtps://` for direct TLS. Percent-encode special characters in credentials and omit query parameters. Keep the file private.

### Development mail

Development needs no external provider. Protect the Mailpit inbox because it contains activation and recovery links. If you invoke Compose directly, enable `--profile development` as well as the database profile. To return to production, set `AMATE_MODE=production` and start the production images. Connect always runs in production mode.

## Operations

| Command | Effect |
| --- | --- |
| `make init` | Generate private credentials in `.local/server.env` once. |
| `make server` or `make up` | Initialize, build images, prepare storage, apply migrations and wait for readiness. |
| `make start` | Restart locally from installed images without downloading or building. |
| `make down` | Stop services and keep data volumes. |
| `make ps` and `make logs SERVICE=web` | Inspect services. An exit status of 0 is expected for `migrate` and `storage-init`. |
| `make health` | Check web and collaboration readiness, internal route isolation, OAuth discovery and rejection of unauthorized MCP calls. |
| `make check` | Validate Compose, Caddy and Connect configuration. |
| `make mail-code` | Generate a production mail setup code on the running server. |
| `make smoke` | Exercise registration, private images, document editing, WebSockets, OAuth consent and revocation with a test account. Use an isolated development installation with Mailpit. |
| `make monitor` | Start Prometheus and check five probes. Open [the local dashboard](http://127.0.0.1:9198). |
| `make ai` | Install or check the Ollama chat model. Use `make smoke SMOKE_AI=1` in development to request a real response. |

Before upgrading, back up, update the checkout and repeat `make server`. If you use Connect, repeat the original `make connect` command to retain the HTTPS origin. Use `make disconnect` to return to localhost. Restart optional services explicitly after `make down`.

### Configuration and data

Run `make init` before the first startup if you need different ports. Edit `APP_PORT`, `AMATE_APP_PORT`, `MAIL_PORT`, `PUBLISH_PORT` or `MONITOR_PORT` in `.local/server.env`. Keep a private copy of the file. For direct Compose use with the default configuration, run the following commands.

```sh
make init
docker compose --env-file .local/server.env up -d --build --wait
docker compose --env-file .local/server.env ps
```

- **Database** stores accounts, sessions, permissions, Yjs documents and revisions. PostgreSQL uses the `database` volume by default. PGlite uses `lite`. PostgreSQL migrations run with owner credentials while web and collaboration use the application role. Follow the [database migration procedure](../../docs/database.md) to switch providers.
- **Garage** stores files, images and recordings in `objects`. [@amate/storage](../../packages/storage/src/s3.ts) uses the S3 protocol on the Docker network. Workspace owners can configure [one-way S3 synchronization](storage.md) separately.
- **Collaboration** has a single owner for the live Y.Doc. Browser and MCP writes go through that service. Redis uses `cache`. Never run a second collaboration process against the installation.
- **Caddy** serves the editor, MCP and `/collab` on local port 3180. Internal collaboration and data services stay inside Docker. Registration is available locally. Keep metrics and development mail private.
- **Mini apps** run in an isolated process without server credentials. Keep the local iframe at `http://127.0.0.1:3181` separate from `http://localhost:3180`. Remote access requires a [second HTTPS site](../../apps/connect/README.md#your-own-reverse-proxy).
- **Resource limits** are optional. Set `AMATE_MEMBER_LIMIT` to a positive integer to cap membership. Zero means unlimited. The database owner can set a workspace byte limit in `workspace_limits`.

### Models and integrations

The web service builds the semantic index locally. Set `KNOWLEDGE_EMBEDDINGS=off` before building to skip the model download. Dictation may download a model on first use. Store optional web credentials in `.local/server-integrations.env`.

Members can choose Ollama, their own OpenAI, Anthropic or Google key, a [ChatGPT connection](../../PRODUCT.md#model-connections), or no model. External services receive the context sent to them. Disable personal subscription connections with `SCRIBA_SUBSCRIPTIONS_ENABLED=false`.

Run `make ai` to start bundled Ollama and download its model. Allow several GB of disk space.

To use Ollama already running on the Docker Desktop host, open **Ollama → Amate Server** in the setup wizard. When the only account is setting up its first workspace as administrator, the wizard lists detected host models. Select one to preview the settings, or use `ollama list` on the host. Choose a locally installed model with tool support.

[View the mobile setup example](ollama-host.png)

Update `.local/server.env` with your chosen model.

```dotenv
OLLAMA_BASE_URL=http://host.docker.internal:11434/v1
OLLAMA_MODEL=llama3.1:8b
```

Repeat the original startup command, including the same `make connect` options for remote access. Run `make ai` to check the model catalog. Return to the wizard and confirm the active server model. **Continue** checks tool support and sends a short test prompt. If the check fails, retry or skip AI and configure it later.

## Publishing

Administrators can use **Share → Publish** or **Settings → Publishing**. Readers must be able to reach the active origin. Use a [separate reading domain](../../apps/connect/README.md#separate-reading-domain) to expose selected pages to the Internet while keeping the editor private.

Each provider and address has its own site. Returning to an earlier origin makes its enabled releases available again. Legacy publications remain hidden until reviewed and republished.

- Set the site name, description, logo and home page. An optional password grants a browser pass for up to two hours. A new site revision invalidates the pass.
- Review included pages. Published snapshots stay fixed until you publish again. Automatic updates apply only to pages explicitly selected for live updates. New descendants require review.
- Indexing starts disabled. Only Internet destinations without a password can enable it. Public comments require the application origin and a verified account to write.
- Disabling a site retains its data. **Unpublish everything** removes published copies, public comments and site settings for every destination in the workspace, including disconnected ones. Source documents remain intact.

## Backup and recovery

Run `make backup` while the server is running. Writers pause during the copy and restart afterward. The directory under `.local/backups/` contains a PostgreSQL dump or cold PGlite archive, Garage objects and SHA-256 checksums. Encrypt the backup and store it off the host. Preserve `.local/server.env` and operator credentials separately. Test mailboxes, caches, metrics, models and tunnel state are excluded. Manage external S3 copies separately.

To rehearse recovery, use an isolated host, the original secrets and a fresh project name beginning with `amate-restore-`. Substitute the backup path printed by `make backup`.

```sh
make restore BACKUP=.local/backups/amate-DATE-SUFFIX PROJECT=amate-restore-check
export COMPOSE_PROJECT_NAME=amate-restore-check
export SERVER_ENV=.local/amate-restore-check.env
export APP_PORT=3280 AMATE_APP_PORT=3281 MAIL_PORT=9225
make server
make health
```

Restore verifies checksums and rejects existing destination volumes. Review the generated environment file, unused ports and mail settings before startup. Prevent a test copy from sending real mail. Open [the restored installation](http://localhost:3280) and check documents and attachments. Run `make down` in the same shell to stop the rehearsal. Retain the project name, environment file and port settings for any future commands on that copy.

## Development

Use a separate checkout and Compose project. `make dev` mounts the repository and reuses the selected project's data. Repeat it after dependency or migration changes. `make dev DEV_WEB_MODE=prebuilt` uses Node.js, pnpm and rsync on the host to build Next.js and serves the result in Docker. Return to production images with `make server`.

To run web, collaboration and the mini app runtime on the host, stop the previous stack with `make down`. Run `pnpm install --frozen-lockfile` and `make db-local` with bundled PostgreSQL. This exposes PostgreSQL (55322), Redis (56379), SMTP (11025) and Garage (53900) on loopback. Copy [the environment template](../../.env.example) to `.env.local` and replace the placeholders using `.local/server.env`, including the auth and collaboration secrets. Run `pnpm dev` and open [localhost:3000](http://localhost:3000). Stop those processes before switching back to Docker.
