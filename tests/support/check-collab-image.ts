import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { EDITOR_PROTOCOL_VERSION } from '../../packages/editor/src/collaboration-protocol';
import { computeReleaseFingerprint, releaseRoot } from '../../apps/collab/src/release-fingerprint';

// All credentials and data belong to this disposable Docker network. No host
// ports, production variables, application accounts or outbound mail are used.
const prefix = `amate-release-${randomUUID().slice(0, 8)}`;
const database = `${prefix}-db`, bridge = `${prefix}-bridge`, normal = `${prefix}-normal`, recovery = `${prefix}-recovery`;
const containers: string[] = [];
const image = process.env.COLLAB_IMAGE || 'amate-collab:ci';
const commit = 'a'.repeat(40), previous = 'b'.repeat(40);
const connection = 'postgresql://amate:disposable_smoke_password@db:5432/amate';
const secret = crypto.randomUUID();
const dockerEnv = { ...process.env };
for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH']) delete dockerEnv[key];
function docker(args: string[], input?: string) {
  return execFileSync('docker', ['--host=unix:///var/run/docker.sock', ...args], { input, encoding: 'utf8', env: dockerEnv, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 }).trim();
}
function launch(name: string, args: string[]) { containers.push(name); docker(['run', '-d', '--name', name, '--network', prefix, ...args]); }
async function until<T>(read: () => T, ready: (value: T) => boolean) {
  const deadline = Date.now() + 60_000;
  do { try { const result = read(); if (ready(result)) return result; } catch { /* Container startup is asynchronous. */ } await delay(250); } while (Date.now() < deadline);
  throw new Error('Disposable collaboration image did not become ready.');
}
function health(container: string, path = '/health') {
  return JSON.parse(docker(['exec', '-i', container, 'node', '--input-type=module'], `const r=await fetch('http://127.0.0.1:1234${path}'); console.log(JSON.stringify({code:r.status,...await r.json()}));`));
}
const environment = ['-e', `DATABASE_DIRECT_URL=${connection}`, '-e', `DATABASE_URL=${connection}`, '-e', `COLLABORATION_SECRET=${secret}`, '-e', `RENDER_GIT_COMMIT=${commit}`, '-e', 'HOST=0.0.0.0', '-e', 'PORT=1234'];
let networkCreated = false;
try {
  docker(['network', 'create', prefix]); networkCreated = true;
  launch(database, ['--network-alias', 'db', '-e', 'POSTGRES_USER=amate', '-e', 'POSTGRES_PASSWORD=disposable_smoke_password', '-e', 'POSTGRES_DB=amate', 'postgres:17-alpine']);
  await until(() => docker(['exec', database, 'pg_isready', '-U', 'amate']), value => value.includes('accepting connections'));
  launch(bridge, [...environment, image, 'node', '--import', 'tsx', 'src/maintenance.ts', previous, String(EDITOR_PROTOCOL_VERSION)]);
  const ready = await until(() => health(bridge, '/maintenance/ready'), value => value.code === 200);
  assert.equal(ready.deploymentCommit, commit); assert.equal(ready.ownerActive, false); assert.equal(ready.migrations, 'ready');
  console.info('Production image: maintenance waited for ownership and migrated an empty PostgreSQL database.');

  docker(['exec', '-i', bridge, 'node', '--import', 'tsx', '--input-type=module'], `
    import {Client} from 'pg'; import * as Y from 'yjs'; import {createDocument,readDocument} from '@amate/editor';
    const db=new Client({connectionString:process.env.DATABASE_DIRECT_URL}); await db.connect();
    await db.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', ['smoke-owner','Smoke','smoke@example.test']);
    await db.query('INSERT INTO workspaces (id,name,created_by) VALUES ($1,$2,$3)', ['smoke-space','Smoke','smoke-owner']);
    await db.query('INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,$3)', ['smoke-space','smoke-owner','admin']);
    await db.query('INSERT INTO documents (id,workspace_id,title,created_by) VALUES ($1,$2,$3,$4)', ['smoke-doc','smoke-space','Smoke','smoke-owner']);
    const doc=createDocument('Preserved before deployment.'); const view=readDocument(doc);
    await db.query('INSERT INTO document_snapshots (id,document_id,state,revision,markdown,reason) VALUES ($1,$2,$3,$4,$5,$6)', ['smoke-snapshot','smoke-doc',Buffer.from(Y.encodeStateAsUpdate(doc)),view.revision,view.markdown,'created']);
    doc.destroy(); await db.end();
  `);
  docker(['stop', '-t', '30', bridge]);
  launch(normal, [...environment, image]);
  const started = await until(() => health(normal), value => value.code === 200 && value.editorProtocol === EDITOR_PROTOCOL_VERSION);
  assert.equal(started.deploymentCommit, commit); assert.equal(started.maintenance, undefined);
  // Vercel and the Render job hash this checkout; the image must report the same release.
  assert.equal(started.releaseFingerprint, computeReleaseFingerprint(releaseRoot), 'The image fingerprint differs from the checkout: keep COLLAB_RELEASE_INPUTS in sync with the Dockerfile.');
  const client = `
    import {SignJWT} from 'jose';
    const token=await new SignJWT({documentId:'smoke-doc',workspaceId:'smoke-space',role:'admin',name:'Smoke'})
      .setProtectedHeader({alg:'HS256'}).setSubject('smoke-owner').setAudience('amate-collab').setIssuedAt().setExpirationTime('60s').sign(new TextEncoder().encode(process.env.COLLABORATION_SECRET));
    async function call(action,body={}) { const r=await fetch('http://127.0.0.1:1234/documents/smoke-doc/'+action,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)}); if(!r.ok) throw new Error('Collaboration HTTP '+r.status); return r.json(); }
  `;
  const updated = JSON.parse(docker(['exec', '-i', normal, 'node', '--input-type=module'], client + `const before=await call('read'); if(!before.markdown.includes('Preserved before deployment.')) throw new Error('Content changed during maintenance'); console.log(JSON.stringify(await call('edit',{expectedRevision:before.revision,markdown:'Persisted after deployment.'})));`));
  assert.equal(updated.markdown, 'Persisted after deployment.');
  docker(['stop', '-t', '30', normal]);
  launch(recovery, [...environment, image, 'node', '--import', 'tsx', 'src/maintenance.ts', previous, String(EDITOR_PROTOCOL_VERSION), '--rollback']);
  const recovered = await until(() => health(recovery, '/maintenance/ready'), value => value.code === 200);
  assert.equal(recovered.migrations, 'skipped'); assert.equal(recovered.ownerActive, false);
  docker(['stop', '-t', '30', recovery]); docker(['start', normal]);
  await until(() => health(normal), value => value.code === 200);
  const reopened = JSON.parse(docker(['exec', '-i', normal, 'node', '--input-type=module'], client + `console.log(JSON.stringify(await call('read')));`));
  assert.equal(reopened.markdown, 'Persisted after deployment.');
  console.info('Production image: authenticated read/edit, rollback maintenance and persistence after restart passed.');
} catch (error) {
  for (const container of containers) {
    const logs = spawnSync('docker', ['--host=unix:///var/run/docker.sock', 'logs', '--tail', '30', container], { env: dockerEnv, encoding: 'utf8', timeout: 10_000 });
    console.error(`${container}:\n${logs.stdout || ''}${logs.stderr || ''}`);
  }
  throw error;
} finally {
  if (containers.length) try { docker(['rm', '-f', '-v', ...containers]); } catch { /* Only this run's disposable containers. */ }
  if (networkCreated) try { docker(['network', 'rm', prefix]); } catch { /* Report the original failure, if any. */ }
}
