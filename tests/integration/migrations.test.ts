import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Client } from 'pg';
import { expect, it } from 'vitest';

it('serializes concurrent deploy migrations and preserves data when repeated', async () => {
  const source = new URL(process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || '');
  if (!['127.0.0.1', 'localhost'].includes(source.hostname)) throw new Error('Migration integration test requires local disposable PostgreSQL.');
  const control = new Client({ connectionString: source.toString() });
  const name = `migration_${randomUUID().replaceAll('-', '')}`;
  await control.connect();
  let check: Client | undefined;
  try {
    await control.query(`CREATE DATABASE "${name}"`);
    source.pathname = `/${name}`;
    function runMigration(connection = source.toString(), migrationUrl = '') {
      return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'src/migrate.ts'], { cwd: 'packages/db', env: { ...process.env, DATABASE_MIGRATION_URL: migrationUrl, DATABASE_DIRECT_URL: connection, DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:1/unused' }, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
        child.on('error', reject); child.on('close', code => resolve({ code, output }));
      });
    }
    const results = await Promise.all([runMigration(), runMigration()]);
    expect(results.map(result => result.code)).toEqual([0, 0]);
    check = new Client({ connectionString: source.toString() }); await check.connect();
    const migrationCount = Number((await check.query('SELECT count(*) FROM drizzle.__drizzle_migrations')).rows[0].count);
    expect(migrationCount).toBeGreaterThan(0);
    await check.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', ['migration-canary', 'Preservar', 'migration@example.test']);
    expect((await runMigration('postgresql://unused:unused@127.0.0.1:1/unused', source.toString())).code).toBe(0);
    expect(Number((await check.query('SELECT count(*) FROM drizzle.__drizzle_migrations')).rows[0].count)).toBe(migrationCount);
    expect((await check.query('SELECT name FROM "user" WHERE id=$1', ['migration-canary'])).rows).toEqual([{ name: 'Preservar' }]);
    // A genuine connection failure exits nonzero without printing credentials.
    const failed = await runMigration('postgresql://unused:do-not-log-this@127.0.0.1:1/unused');
    expect(failed.code).toBe(1); expect(failed.output).not.toContain('do-not-log-this');
  } finally {
    await check?.end();
    await control.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await control.end();
  }
}, 30000);
