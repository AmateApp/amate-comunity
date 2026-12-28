import EmbeddedPostgres from 'embedded-postgres';
import { spawn, type ChildProcess } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, open, rm, symlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { closeDb, getDb } from '../../packages/db/src/index';
import { createMailApi } from './mail-api';
import { createBlobApi, configureBlobTestEnv } from './blob-api';

export default async function setup() {
  const root = resolve('.local');
  await mkdir(root, { recursive: true });
  const database = new EmbeddedPostgres({
    databaseDir: resolve(root, `e2e-postgres-${process.pid}`), user: 'amate', password: 'e2e_disposable',
    port: 55434, persistent: false, createPostgresUser: false,
    postgresFlags: ['-h', '127.0.0.1', '-k', root], onLog: () => {}, onError: () => {},
  });
  const children: ChildProcess[] = [];
  let scribaWeb: string | undefined;
  let mail: Awaited<ReturnType<typeof createMailApi>> | undefined;
  let blob: Awaited<ReturnType<typeof createBlobApi>> | undefined;
  const handles: Awaited<ReturnType<typeof open>>[] = [];
  const stop = async () => {
    for (const child of children.reverse()) {
      if (child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* Already stopped. */ } }
    }
    await Promise.all(handles.map(handle => handle.close()));
    await mail?.close();
    await blob?.close();
    await database.stop();
    if (scribaWeb) await rm(scribaWeb, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  };
  await database.initialise();
  await database.start();
  try {
    mail = await createMailApi(0);
    blob = await createBlobApi(0); configureBlobTestEnv(blob.url);
    await database.createDatabase('amate_e2e');
    const environment = {
      ...process.env, NODE_ENV: 'production', WEB_URL: 'http://localhost:3015',
      DATABASE_URL: 'postgresql://amate:e2e_disposable@127.0.0.1:55434/amate_e2e',
      DATABASE_DIRECT_URL: 'postgresql://amate:e2e_disposable@127.0.0.1:55434/amate_e2e',
      DATABASE_MIGRATION_URL: '',
      BETTER_AUTH_URL: 'http://localhost:3015', NEXT_PUBLIC_APP_URL: 'http://localhost:3015',
      BETTER_AUTH_SECRET: 'disposable_browser_auth_secret_123456789012345678901234567890',
      COLLABORATION_SECRET: 'disposable_browser_ws_secret_123456789012345678901234567890',
      COLLABORATION_HTTP_URL: 'http://127.0.0.1:1238', COLLABORATION_PUBLIC_URL: 'ws://localhost:1238',
      COLLABORATION_ALLOWED_ORIGINS: 'http://localhost:3015,http://localhost:13083', PORT: '1238', REDIS_URL: '',
      AMATE_APP_ORIGIN: 'http://127.0.0.1:13082', AMATE_APP_PORT: '13082', AMATE_APP_HOSTS: 'http://localhost:3015', AMATE_APP_LOCAL: '1',
      MAIL_FROM: 'a·mate <noreply@amate.localhost>', MAIL_TEST_URL: mail.url, RESEND_BASE_URL: mail.url, RESEND_API_KEY: 're_test_disposable',
    };
    Object.assign(process.env, environment);
    await migrate(getDb(), { migrationsFolder: resolve('packages/db/migrations') });
    await closeDb();
    let webArgs = ['--filter', '@amate/web', 'start', '--port', '3015'];
    if (process.env.AMATE_SCRIBA_RUNTIME === 'codex-local') {
      // A separate Next project directory keeps the developer's active .next/dev lock and generated files intact.
      scribaWeb = await mkdtemp(resolve(root, 'scriba-web-'));
      await cp(resolve('apps/web/src'), resolve(scribaWeb, 'src'), { recursive: true });
      for (const file of ['public', 'node_modules', '.models']) await symlink(resolve('apps/web', file), resolve(scribaWeb, file), 'dir');
      for (const file of ['package.json', 'next.config.ts', 'tsconfig.json', 'postcss.config.mjs'])
        await copyFile(resolve('apps/web', file), resolve(scribaWeb, file));
      webArgs = ['--filter', '@amate/web', 'exec', 'next', 'dev', scribaWeb, '--hostname', '127.0.0.1', '--port', '3015'];
    }
    for (const [name, args] of [
      ['runtime', ['exec', 'node', 'apps/app-runtime/server.mjs']],
      ['web', webArgs],
      ['collab', ['--filter', '@amate/collab', 'start']],
    ] as const) {
      const log = await open(resolve(root, `e2e-${name}.log`), 'w'); handles.push(log);
      const env = name === 'web' ? {
        ...environment,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(resolve('tests/support/scriba-provider-fixture.mjs')).href].filter(Boolean).join(' '),
        ...(scribaWeb && { NODE_ENV: 'development', AI_GATEWAY_API_KEY: '', VERCEL_OIDC_TOKEN: '' }),
      } : environment;
      const child = spawn('pnpm', [...args], { env, detached: true, stdio: ['ignore', log.fd, log.fd] });
      children.push(child);
    }
    for (const url of ['http://localhost:3015/api/health', 'http://localhost:1238/health', 'http://127.0.0.1:13082/health']) {
      const deadline = Date.now() + 60000;
      for (;;) {
        try { if ((await fetch(url, { signal: AbortSignal.timeout(4000) })).ok) break; } catch { /* Wait for owned test processes to listen. */ }
        if (Date.now() > deadline) throw new Error(`No arrancó ${url}. Revisa .local/e2e-web.log y .local/e2e-collab.log.`);
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
    return stop;
  } catch (error) { await stop(); throw error; }
}
