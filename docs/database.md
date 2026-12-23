# Database selection, migration and recovery

Amate runs one database per installation. Every provider uses the PostgreSQL protocol, shared SQL migrations and the same Yjs snapshot format. This is a PostgreSQL-compatible interface. Other SQL dialects are outside its scope.

| Target | Use it for | Trade-off |
| --- | --- | --- |
| `pglite` | Personal, local use | A single embedded engine in an isolated container serializes transactions. Keep one collaboration process. |
| `postgres` | Local teams, production or direct control | Bundled PostgreSQL 17. This starts first so registration works before setup. |
| `supabase` | A managed team installation | Requires an empty, dedicated project, an owner connection and trusted TLS. |
| `external` | A dedicated PostgreSQL server maintained by your organization | You manage database operations, TLS, roles and availability. |

The setup wizard and **Settings → Database** show the active provider, recommendations and an exact operator command. Only someone with access to the installation can move data. No database credentials belong in a browser or an issue.

## Prepare a remote target

Skip this section for both local choices. Create a new, empty, dedicated PostgreSQL 17 database or Supabase project. Use the database connection string, never a Supabase API key. The operator account must own the public schema and be able to create the dedicated `amate_app` login and manage its permissions. Do not use a cluster shared with an unrelated application that already has this role. For Supabase disable the Data API and public schema exposure. Amate revokes public schema access from API roles. Use a direct session, never a transaction pooler. The server must be able to reach the hostname.

Create `.local/database-owner.env` with mode 0600. Put one line in it. Percent-encode reserved password characters. Supply a trusted issuer in `.local/db-ca/root.pem` if your provider needs a private CA. This file must be readable inside the container and contain only public certificates. Amate verifies the hostname and certificate.

```dotenv
AMATE_REMOTE_URL='postgresql://postgres:PERCENT_ENCODED_PASSWORD@db.example.org:5432/postgres?sslmode=verify-full'
```

The migration job derives and verifies the limited runtime URL, saved in `.local/database-app.env`. Keep these files separate. Preserve the active credentials until the move is verified. To change between two remote databases, first move to bundled PostgreSQL, verify the copy, then replace the owner file and move to the new target.

## Move the installation

1. Update and run the current version first. Check `make health` and `make backup`. Save the env files privately. Ensure enough disk for both copies. Schedule downtime and stop independent writers. Run only one operator command at a time.
2. Select a different target. For example, run `make database TARGET=pglite` or `make database TARGET=supabase`. The command stages a fresh local data directory or checks that the hosted destination is empty, applies migrations, then pauses web, collaboration and maintenance.
3. The transfer takes a repeatable-read source snapshot. It copies application tables in batches, compares row counts and content digests, checks foreign keys and restores sequence positions. The configuration switches only after the destination commits. The source is retained. Uploaded objects remain in the same storage backend. Keep your existing encryption keys.
4. Repeat your usual `make server`, `make dev`, or `make connect` command. Run `make health`, reload Settings, open a document, check attachments and verify an edit before admitting users.

If the transfer stops, inspect the provider selected in `.local/server.env`. If the switch did not finish, restart the original installation with its original command. Use an empty target for a retry. After a successful switch the previous config lives in `.local/server.env.before-data_*`. To revert before any new writes, stop services, restore that file and the corresponding credentials, and repeat the original startup command. After new writes, use another verified migration or restore a tested backup to an isolated project. Switching back to a stale copy loses subsequent changes.

A database migration does not copy a separate S3 bucket or move a whole machine. Preserve local object volumes and operator secrets. Keep old copies protected until you verify the new installation and can safely retire them.
