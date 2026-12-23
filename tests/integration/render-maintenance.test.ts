import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { applyMigrations, startMaintenance } from '../../apps/collab/src/maintenance';

it.each([false, true])('waits for the real PostgreSQL owner before becoming ready (rollback=%s)', async skipMigrations => {
  const owner = new Client({ connectionString: process.env.DATABASE_DIRECT_URL });
  await owner.connect();
  await owner.query("SELECT pg_advisory_lock(hashtext('amate-collab-owner'))");
  const migrate = vi.fn(applyMigrations);
  const maintenance = await startMaintenance({ port: 0, host: '127.0.0.1', intervalMs: 20, migrate, skipMigrations });
  try {
    const address = maintenance.server.address();
    if (!address || typeof address === 'string') throw new Error('Maintenance server not listening');
    const url = `http://127.0.0.1:${address.port}`;
    await expect.poll(async () => (await (await fetch(`${url}/health`)).json()).ownerActive).toBe(true);
    expect((await fetch(`${url}/maintenance/ready`)).status).toBe(503);
    expect((await fetch(`${url}/documents/example/read`, { method: 'POST' })).status).toBe(503);
    expect(migrate).not.toHaveBeenCalled();
    await owner.end(); // Releases only this test's own session/lock.
    await expect.poll(async () => (await fetch(`${url}/maintenance/ready`)).status, { timeout: 15_000 }).toBe(200);
    expect(migrate).toHaveBeenCalledTimes(skipMigrations ? 0 : 1);
    expect(await (await fetch(`${url}/maintenance/ready`)).json()).toMatchObject({ status: 'ready', maintenance: true, ownerActive: false, migrations: skipMigrations ? 'skipped' : 'ready' });
    // A second owner must make readiness false again, even after migrations.
    const another = new Client({ connectionString: process.env.DATABASE_DIRECT_URL });
    await another.connect();
    try {
      await another.query("SELECT pg_advisory_lock(hashtext('amate-collab-owner'))");
      await expect.poll(async () => (await fetch(`${url}/maintenance/ready`)).status).toBe(503);
      expect(migrate).toHaveBeenCalledTimes(skipMigrations ? 0 : 1);
    } finally { await another.end(); }
  } finally { await owner.end().catch(() => undefined); await maintenance.stop(); }
}, 30_000);

it('never reports readiness when the database check or migrations fail', async () => {
  const migrate = vi.fn().mockRejectedValue(new Error('do-not-log-credentials'));
  let unavailable = true;
  const maintenance = await startMaintenance({ port: 0, host: '127.0.0.1', intervalMs: 10, inspectOwner: async () => { if (unavailable) throw new Error('private-connection-string'); return false; }, migrate });
  try {
    const address = maintenance.server.address();
    if (!address || typeof address === 'string') throw new Error('No listening address');
    const url = `http://127.0.0.1:${address.port}`;
    expect((await fetch(`${url}/health`)).status).toBe(200);
    expect((await fetch(`${url}/maintenance/ready`)).status).toBe(503);
    expect(migrate).not.toHaveBeenCalled();
    unavailable = false;
    await expect.poll(async () => (await (await fetch(`${url}/health`)).json()).migrations).toBe('failed');
    expect((await fetch(`${url}/maintenance/ready`)).status).toBe(503);
    expect(migrate).toHaveBeenCalledOnce();
  } finally { await maintenance.stop(); }
});
