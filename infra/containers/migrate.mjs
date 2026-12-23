// Only the one-shot migration task receives credentials for the database owner.
import pg from 'pg';
import { spawnSync } from 'node:child_process';

const owner = new pg.Client({ connectionString: process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_DIRECT_URL });
await owner.connect();
try {
  await owner.query("SELECT pg_advisory_lock(hashtext('amate-role-bootstrap'))");
  if (process.env.AMATE_DATABASE !== 'pglite') {
  const password = process.env.APP_DB_PASSWORD;
  if (!password) throw new Error('APP_DB_PASSWORD is required');
  // PostgreSQL's format(%L) quotes credentials without shell interpolation.
  const {
    rows: [role],
  } = await owner.query(
    `
    SELECT format(CASE WHEN EXISTS (SELECT FROM pg_roles WHERE rolname='amate_app')
      THEN 'ALTER ROLE amate_app LOGIN PASSWORD %L'
      ELSE 'CREATE ROLE amate_app LOGIN PASSWORD %L' END, $1::text) AS ddl`,
    [password],
  );
  await owner.query(role.ddl);
  await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  }
  const result = spawnSync(process.execPath, ['--import', 'tsx', '../../packages/db/src/migrate.ts'], {
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('Schema migration failed');
} finally {
  await owner.end();
}
