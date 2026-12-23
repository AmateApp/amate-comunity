import assert from 'node:assert/strict';
import { get } from 'node:http';

const origin = process.env.BETTER_AUTH_URL;
const proxy = 'http://proxy:8080';
async function check(url, status = 200, options = {}) {
  const response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, status, url);
  console.log(response.status, url);
  return response;
}

// Exercise Caddy's policy before the catch-all web route. Fetch controls Host itself.
function gateway(host, proto, path = '/api/ready') {
  return new Promise((resolve, reject) => {
    const headers = { host, 'X-Forwarded-Proto': proto };
    get(proxy + path, { headers, signal: AbortSignal.timeout(15000) }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
}
const canonical = new URL(origin);
assert.equal(await gateway('other.invalid', 'https'), 421, 'Unexpected Host must be rejected');
assert.equal(await gateway(canonical.host, canonical.protocol.slice(0, -1)), 200);
if (canonical.hostname === 'localhost') {
  assert.equal(await gateway('127.0.0.1', 'http'), 421);
  assert.equal(await gateway('127.0.0.1', 'http', '/api/scriba/oauth/openai?error=access_denied'), 307);
}
if (canonical.protocol === 'https:') {
  assert.equal(await gateway(canonical.host, 'http'), 403, 'Plain HTTP must not reach Connect');
}
await check(proxy + '/api/ready');
await check('http://collab:1234/ready');
await check(proxy + '/collab', 404);
await check(proxy + '/api/maintenance/jobs', 404);
const resource = await (await check(proxy + '/.well-known/oauth-protected-resource/mcp')).json();
assert.equal(resource.resource, origin + '/mcp');
assert.deepEqual(resource.authorization_servers, [origin + '/api/auth']);
const metadata = await (await check(proxy + '/.well-known/oauth-authorization-server/api/auth')).json();
for (const field of ['issuer', 'registration_endpoint', 'authorization_endpoint', 'token_endpoint']) {
  assert.equal(new URL(metadata[field]).origin, origin);
}
const response = await check(proxy + '/mcp', 401, { method: 'POST' });
assert.ok(response.headers.get('www-authenticate')?.includes('resource_metadata'));
await check(proxy + '/mcp', 403, { method: 'POST', headers: { origin: 'https://other.invalid' } });
console.log('Amate Server ·', origin, '· MCP with OAuth');
