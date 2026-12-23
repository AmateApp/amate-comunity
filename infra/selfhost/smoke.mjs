// Runs only inside the disposable-mail Compose setup. Never prints credentials or activation links.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const origin = process.env.BETTER_AUTH_URL;
assert.ok(['community', 'self-hosted'].includes(process.env.AMATE_EDITION));
assert.ok(!process.env.AMATE_CONNECT_PROVIDER, 'Run make disconnect before the local smoke test');
if (process.env.AMATE_EDITION === 'community') {
  assert.equal(process.env.AMATE_MODE, 'development', 'Use make dev before make smoke. Production email is never used for smoke tests.');
} else assert.equal(process.env.SMTP_URL, 'smtp://mail:1025', 'Smoke tests require the bundled Mailpit');
const base = 'http://proxy:8080';
const email = 'amate-smoke-' + randomUUID() + '@example.test';
const password = randomUUID() + '!a8';
let cookie = '';
const http = (path, options = {}) =>
  fetch(base + path, {
    ...options,
    headers: { origin, cookie, ...options.headers },
    signal: AbortSignal.timeout(160000),
  });
async function json(path, body, method = 'POST') {
  const result = await http(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.ok(result.ok, path + ' returned ' + result.status);
  return result;
}
const sourceArchive = await http('/amate-source.tar.gz', { method: 'HEAD', redirect: 'manual' });
assert.equal(sourceArchive.status, 404, 'The repository archive must not be publicly available');
await json('/api/account/register', { email });
let activation;
for (let i = 0; i < 15 && !activation; i++) {
  const list = await (
    await fetch('http://mail:8025/api/v1/search?query=' + encodeURIComponent('to:' + email))
  ).json();
  if (list.messages?.length) {
    const letter = await (await fetch('http://mail:8025/api/v1/message/' + list.messages[0].ID)).json();
    activation = letter.Text?.match(/\/activate\?token=([^&\s]+)/)?.[1];
  }
  if (!activation) await delay(300);
}
assert.ok(activation, 'Activation email');
await json('/api/account/activate', {
  token: activation,
  name: 'Amate Smoke',
  password,
  confirmPassword: password,
});
const login = await json('/api/auth/sign-in/email', { email, password });
cookie = login.headers
  .getSetCookie()
  .map((value) => value.split(';')[0])
  .join('; ');
assert.ok(cookie, 'Authenticated cookie');
try {
  const [workspace] = await (await http('/api/workspaces')).json();
  if (process.env.AMATE_EDITION === 'community') {
    const path = '/api/workspaces/' + workspace.id;
    await json('/api/companion', { name: 'Amber' }, 'PATCH');
    await json(path + '/storage?welcome', { kind: 'local' }, 'PATCH');
    await json(path + '/connect-setup', { provider: 'local' }, 'PATCH');
    const settings = await (await http(path + '/scriba?personal')).json();
    assert.equal(settings.serverOllama, true);
    assert.equal('gatewayModel' in settings, false);
    await json(path + '/scriba?personal&welcome', { mode: 'workspace', revision: settings.active.revision }, 'PATCH');
    const storage = await (await http(path + '/storage')).json();
    assert.equal(storage.target, null);
    assert.equal(storage.pending, 0);
    assert.deepEqual(await (await http(path + '/server-mail')).json(), { state: 'development', provider: null, from: null });
    const connect = { provider: 'tailscale', origin: 'https://amate.test.ts.net' };
    const saved = await (await json(path + '/connect-setup?settings', connect, 'PATCH')).json();
    assert.deepEqual(saved, { storage: { kind: 'local' }, connect });
    await json(path + '/connect-setup?settings', { provider: 'local' }, 'PATCH');
    console.log('Verified onboarding, storage, Mailpit, Connect settings and Ollama.');
  }
  const doc = await (
    await json('/api/documents', { workspaceId: workspace.id, title: 'Prueba Docker', kind: 'page' })
  ).json();
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY1cAAAAASUVORK5CYII=',
    'base64',
  );
  const form = new FormData();
  form.set('file', new Blob([bytes], { type: 'image/png' }), 'prueba.png');
  const upload = await http('/api/documents/' + doc.id + '/images', { method: 'POST', body: form });
  assert.equal(upload.status, 201, 'Private S3 upload');
  const { src } = await upload.json();
  const image = await http(src);
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  assert.equal((await fetch(base + src)).status, 401);
  const session = await (await json('/api/documents/' + doc.id + '/session', {})).json();
  assert.ok(session.token && new URL(session.url).pathname.startsWith('/collab'));
  const upstream = new URL(session.url);
  upstream.host = 'proxy:8080';
  upstream.protocol = 'ws:';
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(upstream, { headers: { Origin: origin } });
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('WebSocket timeout'));
    }, 8000);
    socket.onopen = () => {
      clearTimeout(timeout);
      socket.close();
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timeout);
      reject(new Error('WebSocket upgrade failed'));
    };
  });
  if (process.env.AMATE_EDITION === 'community') {
    const billing = await (await http('/api/workspaces/' + workspace.id + '/billing')).json();
    assert.equal(billing.plan, 'community');
    assert.ok(billing.capacity >= 1 && billing.storageMiB > 0);
    assert.equal((await http('/api/workspaces/' + workspace.id + '/billing/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).status, 404);
    await json('/api/workspaces', { name: 'Espacio fuera del consentimiento' });
    const usage = await (await http('/api/workspaces/' + workspace.id + '/usage')).json();
    assert.equal(usage.spaces.length, 2);
    assert.ok(usage.spaces.find(space => space.id === workspace.id).bytes > 0);
    assert.equal(usage.memberSeats, 1);
    const impact = await (await http('/api/account-impact')).json();
    assert.equal(impact.spaces.filter(space => !space.others).length, 2);
    await checkMcp(workspace.id);
  }
  const settings = await (await http('/api/workspaces/' + workspace.id + '/scriba?settings=1')).json();
  assert.ok(settings.model && settings.models?.length, 'Amber model catalog');
  if (process.env.SMOKE_AI === '1') {
    const reply = await (
      await json('/api/workspaces/' + workspace.id + '/scriba', {
        requestId: randomUUID(),
        question: 'Responde con una frase breve en español para saludar al usuario.',
      })
    ).json();
    assert.ok(reply.answer && reply.state === 'done', 'Amber response');
  }
  console.log(
    'Verified email activation, sign-in, document, private image, WebSocket and Amber' +
      (process.env.SMOKE_AI === '1' ? ' inference.' : ' catalog.'),
  );
} finally {
  const result = await json('/api/account', { confirmation: 'Amate Smoke' }, 'DELETE');
  const deletion = await result.json();
  assert.ok(deletion.success && !deletion.warning, 'Smoke account and its private images were removed');
}

// An agent never receives the user's session. Only the browser consents to the grant.
async function checkMcp(workspaceId) {
  const resource = origin + '/mcp';
  const metadata = await (await http('/.well-known/oauth-authorization-server/api/auth')).json();
  const endpoint = (url) => {
    assert.equal(new URL(url).origin, origin);
    return new URL(url).pathname;
  };
  const callback = 'http://127.0.0.1:9876/oauth/callback';
  const scope = 'documents:read documents:write';
  const agent = (path, body, headers = {}) => fetch(base + path, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'Content-Type': body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json', ...headers },
    body: body instanceof URLSearchParams ? body : JSON.stringify(body),
  });
  const registered = await agent(endpoint(metadata.registration_endpoint), {
    application_type: 'native', client_name: 'Amate Connect smoke', redirect_uris: [callback],
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'], scope,
  });
  assert.ok(registered.ok, 'OAuth registration HTTP ' + registered.status);
  const { client_id } = await registered.json();
  const verifier = randomBytes(32).toString('base64url');
  const state = randomUUID();
  const query = new URLSearchParams({
    client_id, redirect_uri: callback, response_type: 'code', scope, state, resource,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const login = await http(endpoint(metadata.authorization_endpoint) + '?' + query, {
    redirect: 'manual', headers: { accept: 'text/html' },
  });
  const consent = new URL(login.headers.get('location') ?? (await login.json()).url, origin);
  assert.equal(consent.origin, origin);
  assert.equal(consent.pathname, '/consent', 'OAuth consent HTTP ' + login.status);
  const accepted = await json('/api/oauth/consent', {
    oauthQuery: consent.search.slice(1), accept: true, workspaceIds: [workspaceId],
  });
  const returned = new URL((await accepted.json()).url);
  assert.equal(returned.searchParams.get('state'), state);
  const token = await agent(endpoint(metadata.token_endpoint), new URLSearchParams({
    grant_type: 'authorization_code', client_id, code: returned.searchParams.get('code'),
    redirect_uri: callback, code_verifier: verifier, resource,
  }));
  assert.ok(token.ok, 'OAuth token HTTP ' + token.status);
  const { access_token } = await token.json();
  const invoke = (name, args = {}) => agent('/mcp', {
    jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args },
  }, { Authorization: 'Bearer ' + access_token, Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' });
  async function result(name, args) {
    const response = await invoke(name, args);
    assert.equal(response.status, 200, 'MCP ' + name);
    const body = await response.text();
    const message = body.split('\n').find(line => line.startsWith('data:'));
    const { result } = JSON.parse(message ? message.slice(5) : body);
    assert.ok(result && !result.isError, 'MCP ' + name);
    return JSON.parse(result.content[0].text);
  }
  assert.deepEqual((await result('list_workspaces')).map(item => item.id), [workspaceId]);
  const page = await result('create_document', { workspaceId, title: 'MCP', markdown: 'Amate Connect' });
  assert.equal((await result('read_document', { id: page.id })).markdown.trim(), 'Amate Connect');
  assert.equal((await invoke('delete_document', { id: page.id, expectedRevision: 0, operationId: randomUUID() })).status, 403);
  const consents = await (await http('/api/auth/oauth2/get-consents')).json();
  const grant = consents.find(item => item.clientId === client_id);
  await json('/api/auth/oauth2/delete-consent', { id: grant.id });
  assert.equal((await invoke('list_workspaces')).status, 403);
  console.log('Verified MCP OAuth PKCE, scoped read/write, denied deletion and immediate revocation.');
}
