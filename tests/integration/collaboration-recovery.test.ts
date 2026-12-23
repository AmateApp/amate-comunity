import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { SignJWT } from 'jose';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { closeDb, getPool } from '../../packages/db/src';
import { createDocument, editDocument, EDITOR_PROTOCOL_VERSION, isDurable, readDocument, type DocumentView } from '../../packages/editor/src';
import { startCollaborationServer } from '../../apps/collab/src';

const namespace = `recovery-${randomUUID()}`;
const userId = `${namespace}-user`;
const workspaceId = `${namespace}-space`;
const documentId = `${namespace}-document`;
const secret = 'disposable_recovery_secret_123456789012345678901234567890';
let runtime: Awaited<ReturnType<typeof startCollaborationServer>> | undefined;
let control: Client;
let httpUrl = '';
const clients = new Set<HocuspocusProvider>();

async function until(condition: () => boolean | Promise<boolean>) {
  await vi.waitFor(async () => { expect(await condition()).toBe(true); }, { timeout: 10000, interval: 20 });
}

async function ownerPids(): Promise<number[]> {
  const result = await control.query<{ pid: number }>(`
    SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted AND objsubid=1
      AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND classid=((hashtext('amate-collab-owner')::bigint >> 32) & 4294967295)::oid
      AND objid=(hashtext('amate-collab-owner')::bigint & 4294967295)::oid
  `);
  return result.rows.map(row => row.pid);
}

async function terminateOwner() {
  const pids = await ownerPids();
  expect(pids).toHaveLength(1);
  await control.query('SELECT pg_terminate_backend($1)', [pids[0]]);
  await until(async () => (await ownerPids()).length === 0);
  return pids[0];
}

async function token() {
  return new SignJWT({ documentId, workspaceId, role: 'admin', name: 'Recuperación', color: '#687ca0' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(userId).setAudience('amate-collab')
    .setIssuedAt().setExpirationTime('60s').sign(new TextEncoder().encode(secret));
}

async function call(action: string, body: unknown = {}) {
  const response = await fetch(`${httpUrl}/documents/${documentId}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  return { status: response.status, body: await response.json() as DocumentView };
}

async function connect() {
  const document = new Y.Doc();
  let acknowledgement: { revision: string; stateVector: string } | undefined;
  let disconnected = false;
  const provider = new HocuspocusProvider({
    url: httpUrl.replace('http:', 'ws:'), name: documentId, document, token: await token(),
    onStateless({ payload }) {
      const message = JSON.parse(payload);
      if (message.type === 'durable') acknowledgement = message;
    },
    onClose() { disconnected = true; provider.disconnect(); },
  });
  clients.add(provider);
  await until(() => provider.isSynced);
  return {
    document, get disconnected() { return disconnected; },
    async saved() {
      await until(() => Boolean(acknowledgement && acknowledgement.revision === readDocument(document).revision
        && isDurable(Y.encodeStateVector(document), Buffer.from(acknowledgement.stateVector, 'base64'))));
    },
    close() { provider.destroy(); clients.delete(provider); document.destroy(); },
  };
}

describe('collaboration survives loss of its PostgreSQL session', () => {
  beforeAll(async () => {
    const url = process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL;
    // This regression deliberately terminates a database session: local tests only.
    if (!url || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) {
      throw new Error('La prueba de recuperación requiere una base PostgreSQL local aislada.');
    }
    vi.stubEnv('PORT', '0');
    vi.stubEnv('REDIS_URL', '');
    vi.stubEnv('COLLABORATION_SECRET', secret);
    control = new Client({ connectionString: url });
    await control.connect();
    await getPool().query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [userId, namespace, `${namespace}@example.invalid`]);
    await getPool().query('INSERT INTO workspaces (id,name,created_by) VALUES ($1,$2,$3)', [workspaceId, namespace, userId]);
    await getPool().query('INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,$3)', [workspaceId, userId, 'admin']);
    await getPool().query('INSERT INTO documents (id,workspace_id,title,created_by) VALUES ($1,$2,$3,$4)', [documentId, workspaceId, namespace, userId]);
    const document = createDocument('# Recuperación\n\nContenido original.');
    const view = readDocument(document);
    await getPool().query('INSERT INTO document_snapshots (id,document_id,state,revision,markdown,reason) VALUES ($1,$2,$3,$4,$5,$6)',
      [randomUUID(), documentId, Buffer.from(Y.encodeStateAsUpdate(document)), view.revision, view.markdown, 'integration-fixture']);
    document.destroy();
    runtime = await startCollaborationServer({ handleSignals: false });
    httpUrl = `http://127.0.0.1:${(runtime.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const provider of clients) provider.destroy();
    clients.clear();
    await runtime?.stop();
    await control?.query('DELETE FROM workspaces WHERE id=$1', [workspaceId]);
    await control?.query('DELETE FROM "user" WHERE id=$1', [userId]);
    await control?.end();
    await closeDb();
    vi.unstubAllEnvs();
  });

  it('still refuses to start a second owner', async () => {
    const pids = await ownerPids();
    await expect(startCollaborationServer({ handleSignals: false })).rejects.toThrow('A collaboration owner is already running');
    expect(await ownerPids()).toEqual(pids);
    expect((await call('read')).status).toBe(200);
  });

  it('keeps health alive without waking the database and reacquires once for concurrent requests', async () => {
    const original = await call('read');
    for (let cycle = 0; cycle < 2; cycle += 1) {
      const oldPid = await terminateOwner();
      for (let check = 0; check < 3; check += 1) {
        const response = await fetch(`${httpUrl}/health`);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ status: 'ok', editorProtocol: EDITOR_PROTOCOL_VERSION, features: ['document-shares'], releaseFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
      }
      expect(await ownerPids()).toEqual([]);
      const reads = await Promise.all(Array.from({ length: 4 }, () => call('read')));
      for (const read of reads) { expect(read.status).toBe(200); expect(read.body).toEqual(original.body); }
      const pids = await ownerPids();
      expect(pids).toHaveLength(1);
      expect(pids[0]).not.toBe(oldPid);
    }
  });

  it('returns unavailable during recovery if another instance has acquired the lock', async () => {
    await terminateOwner();
    // Wait for the old generation's cleanup, without waking it through an app route.
    await vi.waitFor(async () => { expect((await fetch(`${httpUrl}/health`)).status).toBe(200); });
    const other = await startCollaborationServer({ handleSignals: false });
    try {
      const otherPid = await ownerPids();
      expect((await call('read')).status).toBe(503);
      expect(await ownerPids()).toEqual(otherPid);
    } finally { await other.stop(); }
    expect((await call('read')).status).toBe(200);
    expect(await ownerPids()).toHaveLength(1);
  });

  it('disconnects stale clients without snapshotting and reloads durable WebSocket edits', async () => {
    const first = await connect();
    editDocument(first.document, readDocument(first.document).revision, '# Recuperación\n\nConfirmado antes del cierre.');
    await first.saved();
    const persisted = readDocument(first.document);
    const before = await control.query('SELECT count(*) FROM document_snapshots WHERE document_id=$1', [documentId]);
    await terminateOwner();
    await until(() => first.disconnected);
    first.close();
    // Health must not snapshot an old in-memory document or recreate the lease.
    expect((await fetch(`${httpUrl}/health`)).status).toBe(200);
    expect(await ownerPids()).toEqual([]);
    const after = await control.query('SELECT count(*) FROM document_snapshots WHERE document_id=$1', [documentId]);
    expect(after.rows).toEqual(before.rows);
    const second = await connect();
    try {
      expect(readDocument(second.document)).toEqual(persisted);
      editDocument(second.document, persisted.revision, '# Recuperación\n\nConfirmado después de recuperar la conexión.');
      await second.saved();
      const read = await call('read');
      expect(read.status).toBe(200);
      expect(read.body).toEqual(readDocument(second.document));
    } finally { second.close(); }
  });

  it('closes the listener and releases the owner lock on normal shutdown', async () => {
    await runtime!.stop();
    expect(await ownerPids()).toEqual([]);
    await expect(fetch(`${httpUrl}/health`)).rejects.toThrow();
    await runtime!.stop();
  });
});
