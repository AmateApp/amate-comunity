import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { databaseConnection, sessionDatabaseUrl } from '@amate/db';
import { deploymentIdentity } from './deployment';

// This query only observes the owner on the same primary database. It never
// acquires/releases its lock or terminates a PostgreSQL session.
export const ownerQuery = `SELECT EXISTS (
  SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 1
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND classid = ((hashtext('amate-collab-owner')::bigint >> 32) & 4294967295)::oid
  AND objid = (hashtext('amate-collab-owner')::bigint & 4294967295)::oid
) AS owner_active`;

async function inspectOwner() {
  const connectionString = sessionDatabaseUrl(process.env.DATABASE_DIRECT_URL);
  const client = new Client({ ...databaseConnection(connectionString), connectionTimeoutMillis: 10_000, query_timeout: 10_000 });
  try { await client.connect(); return (await client.query<{ owner_active: boolean }>(ownerQuery)).rows[0]?.owner_active !== false; }
  finally { await client.end(); }
}

export function applyMigrations(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', new URL('../../../packages/db/src/migrate.ts', import.meta.url).pathname], { stdio: 'inherit', signal });
    child.once('error', () => reject(new Error('Migration process failed')));
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Migration process failed')));
  });
}

export async function startMaintenance(options: {
  port?: number; host?: string; intervalMs?: number;
  inspectOwner?: () => Promise<boolean>; migrate?: (signal: AbortSignal) => Promise<void>;
  previousCommit?: string; previousProtocol?: number;
  skipMigrations?: boolean;
} = {}) {
  const abort = new AbortController();
  let ownerActive: boolean | null = null;
  let migrations: 'pending' | 'running' | 'ready' | 'failed' | 'skipped' = 'pending';
  const server = createServer((request, response) => {
    const readiness = request.method === 'GET' && request.url === '/maintenance/ready';
    const health = request.method === 'GET' && request.url === '/health';
    const ready = ownerActive === false && (migrations === 'ready' || migrations === 'skipped');
    response.writeHead(health || (readiness && ready) ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Connection': 'close' });
    response.end(JSON.stringify({ status: health ? 'ok' : readiness && ready ? 'ready' : 'maintenance', maintenance: true, ...deploymentIdentity(),
      previousCommit: options.previousCommit, previousProtocol: options.previousProtocol, ownerActive, migrations }));
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port ?? Number(process.env.PORT ?? 1234), options.host ?? process.env.HOST ?? '0.0.0.0', () => { server.off('error', reject); resolve(); }); });
  console.info(JSON.stringify({ event: 'maintenance_ready' }));
  const monitor = (async () => {
    while (!abort.signal.aborted) {
      try {
        ownerActive = await (options.inspectOwner ?? inspectOwner)();
        if (!ownerActive && migrations === 'pending') {
          if (options.skipMigrations) migrations = 'skipped';
          else {
            migrations = 'running';
            try { await (options.migrate ?? applyMigrations)(abort.signal); migrations = 'ready'; }
            catch { migrations = 'failed'; console.error('Maintenance migrations failed; collaboration remains stopped.'); }
          }
        }
      } catch { ownerActive = null; /* An unavailable DB is never permission to start another owner. */ }
      await delay(options.intervalMs ?? 2000, undefined, { signal: abort.signal }).catch(() => undefined);
    }
  })();
  return { server, async stop() { abort.abort(); await monitor; await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [previousCommit, protocol, mode] = process.argv.slice(2);
  const maintenance = await startMaintenance({ previousCommit, previousProtocol: Number(protocol) || undefined, skipMigrations: mode === '--rollback' });
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => { void maintenance.stop().then(() => process.exit(0), () => process.exit(1)); });
}
