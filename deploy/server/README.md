# Amate Server

[Installation](../../README.md#installation) · [Database migration](../../docs/database.md) · [Amate Connect](../../apps/connect/README.md) · [Detailed Spanish guide](guide.es.md)

Run commands from the repository root. `make init` creates `.local/server.env` once with random secrets. Production starts with `make server`. For initial access on a server, use `ssh -L 3180:127.0.0.1:3180 user@host` and open http://localhost:3180.

## Email

Open /setup/mail and generate a short-lived single-use operator code using `make mail-code`. Supply a verified sender and a Resend key, or a TLS-enabled SMTP host, port and credentials. Reconfigure under **Settings → Mail server**. Environment overrides take precedence. Set MAIL_FROM with RESEND_API_KEY, or set MAIL_FROM, AMATE_MAIL_PROVIDER=smtp and SMTP_URL in the server environment. Never put secrets in tracked files. Development uses Mailpit at http://127.0.0.1:9125.

## Configuration

- Choose a database separately from file storage. Local objects live in Garage. S3 synchronization is optional. [Storage details in Spanish](storage.md).
- The default model is optional. Run `make ai` to start Ollama and download a model. Configure OLLAMA_MODEL and OLLAMA_BASE_URL for your own endpoint. Use KNOWLEDGE_EMBEDDINGS=off to avoid the model download during the web build.
- To limit membership set AMATE_MEMBER_LIMIT to a positive integer. Zero means unlimited. The database owner can set a byte limit in workspace_limits. The default follows available resources.
- Local mini apps use http://127.0.0.1:3181. For remote execution set AMATE_APP_ORIGIN to a separate HTTPS site on a different registrable domain. Forward its traffic to the isolated runtime on 127.0.0.1:3181. Never share authentication cookies with this site.
- Other ports can be set with APP_PORT, AMATE_APP_PORT, MAIL_PORT and PUBLISH_PORT. Keep the editor, database, object store, Redis and mail tools private.
- Updates preserve volumes. Back up, update the checkout, and repeat `make server` or the original `make connect` command to retain the remote origin. Run `make health`, `make ps` or `make logs SERVICE=web`. Use `make down` to stop. Avoid running two projects on the same ports.

## Recovery

Run `make backup` while Server is running. Save the resulting directory, operator env files and secrets in a separate encrypted location. The backup includes local objects and the database. Manage external S3 copies separately. Test recovery on an isolated host with the original secrets and an unused Compose project.

```sh
make restore BACKUP=.local/backups/amate-EXAMPLE PROJECT=amate-restore-check
```

The restore command verifies checksums and creates a local database and object storage. It generates `.local/amate-restore-check.env`. Check ports and mail settings, then start the restored project using the command printed by the script. Never run a restore against live volumes or allow a test copy to send real mail.
