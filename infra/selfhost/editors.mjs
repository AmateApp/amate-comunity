// Authenticated capacity probe for an operator-owned staging workspace. Only sends presence updates.
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { Doc } from 'yjs';

const origin = new URL(process.env.BASE_URL).origin;
const users = JSON.parse(await readFile(process.env.FIXTURES, 'utf8'));
const count = Number(process.env.USERS || users.length);
const seconds = Number(process.env.SECONDS_ACTIVE || 60);
if (
  !Number.isInteger(count) ||
  count < 1 ||
  count > users.length ||
  !Number.isInteger(seconds) ||
  seconds < 1 ||
  seconds > 180
)
  throw new Error('Supply distinct staging sessions and a 1–180 second observation window');
const clients = [],
  times = [];
let disconnects = 0;
async function connect(u, index) {
  const response = await fetch(origin + '/api/documents/' + encodeURIComponent(u.documentId) + '/session', {
    method: 'POST',
    headers: { cookie: u.cookie, origin },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Document session HTTP ' + response.status);
  const { url, token } = await response.json();
  const document = new Doc();
  const start = performance.now();
  const client = new HocuspocusProvider({
    url,
    name: u.documentId,
    token,
    document,
    onDisconnect: () => {
      disconnects++;
    },
  });
  clients.push({ client, document, index });
  while (!client.synced) {
    if (performance.now() - start > 20000) throw new Error('Editor failed to synchronize');
    await delay(50);
  }
  times.push(performance.now() - start);
}
try {
  for (let i = 0; i < count; i += 10) {
    const results = await Promise.allSettled(
      users.slice(i, Math.min(count, i + 10)).map((u, j) => connect(u, i + j)),
    );
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    for (const { client, index } of clients)
      client.setAwarenessField('user', { name: 'Staging ' + index, activeAt: Date.now() });
    await delay(Math.min(5000, Math.max(0, deadline - Date.now())));
  }
  const synced = clients.filter((c) => c.client.synced).length;
  times.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      clients: count,
      synchronizedAtEnd: synced,
      disconnects,
      initialSyncP95Ms: Math.round(times[Math.ceil(times.length * 0.95) - 1]),
    }),
  );
  if (synced !== count) process.exitCode = 1;
} finally {
  for (const { client, document } of clients) {
    client.destroy();
    document.destroy();
  }
}
