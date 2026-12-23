import { config } from 'dotenv';
import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { readFile } from 'node:fs/promises';
import { databaseConnection, sessionDatabaseUrl } from './connection';

if (!process.env.DATABASE_MIGRATION_URL && !process.env.DATABASE_DIRECT_URL && !process.env.DATABASE_URL) {
  config({ path: new URL('../../../.env.local', import.meta.url), quiet: true });
}
const connectionString = sessionDatabaseUrl(process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL);
// Use one dedicated direct connection: a pool may move the advisory lock and
// migration onto different sessions. Disconnecting always releases the lock.
const client = new Client({ ...databaseConnection(connectionString), connectionTimeoutMillis: 10000 });
try {
  await client.connect();
  await client.query("SET lock_timeout = '60s'");
  await client.query("SELECT pg_advisory_lock(hashtext('amate-schema-migrations'))");
  await client.query(await readFile(new URL('../access.sql', import.meta.url), 'utf8'));
  await migrate(drizzle(client), { migrationsFolder: new URL('../migrations/', import.meta.url).pathname });
  console.info('Migraciones aplicadas correctamente.');
} catch (error) {
  const failure = error as { code?: string; cause?: { code?: string } };
  // Do not expose connection strings or SQL values in deployment logs.
  console.error('Fallaron las migraciones.', failure.code || failure.cause?.code || 'Revisa la conexión y las migraciones pendientes.');
  process.exitCode = 1;
} finally { await client.end(); }
