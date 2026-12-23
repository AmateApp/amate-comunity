import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Reopen the former embedded database so its owner can export it to Supabase.
const directory = resolve('.local/postgres');
if (!existsSync(resolve(directory, 'PG_VERSION'))) throw new Error('No existing database found in .local/postgres.');
const database = new EmbeddedPostgres({
  databaseDir: directory, user: 'amate', password: 'amate_local', port: 55432,
  persistent: true, createPostgresUser: false, authMethod: 'scram-sha-256',
  postgresFlags: ['-h', '127.0.0.1', '-k', resolve('.local')],
  onLog: () => {}, onError: (error: unknown) => console.error(String(error)),
});
await database.start();
console.info('The existing PostgreSQL database is ready to export at 127.0.0.1:55432.');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void database.stop().then(() => process.exit(0)); });
await new Promise(() => {});
