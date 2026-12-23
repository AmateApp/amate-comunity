import EmbeddedPostgres from 'embedded-postgres';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, getDb } from '../../packages/db/src/index';

export default async function setup() {
  const root = resolve('.local');
  await mkdir(root, { recursive: true });
  const postgres = new EmbeddedPostgres({
    databaseDir: resolve(root, `test-postgres-${process.pid}`), user: 'amate', password: 'test_local_only',
    port: 55433, persistent: false, createPostgresUser: false,
    postgresFlags: ['-h', '127.0.0.1', '-k', root], onLog: () => {}, onError: () => {},
  });
  await postgres.initialise();
  await postgres.start();
  try {
    await postgres.createDatabase('amate_test');
    process.env.DATABASE_URL = 'postgresql://amate:test_local_only@127.0.0.1:55433/amate_test';
    await migrate(getDb(), { migrationsFolder: resolve('packages/db/migrations') });
    await closeDb();
  } catch (error) { await postgres.stop(); throw error; }
  return async () => { await postgres.stop(); };
}
