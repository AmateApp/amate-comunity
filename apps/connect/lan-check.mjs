// Run on the isolated edge network. Connect to the LAN container but verify
// the same certificate and Host as a browser using the server's private IP.
import { strict as assert } from 'node:assert';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { checkServerIdentity } from 'node:tls';
import { connectHost } from './config.mjs';

const ip = connectHost('lan', process.env.ORIGIN);
const ca = readFileSync('/ca.crt');
function check(path, host = ip) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: 'lan', port: 8443, path, headers: { Host: host },
      ca, servername: '', checkServerIdentity: (_, cert) => checkServerIdentity(ip, cert),
      signal: AbortSignal.timeout(15000),
    }, res => {
      let body = '';
      res.setEncoding('utf8').on('data', part => { body += part; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}
assert.equal((await check('/api/ready')).status, 200);
assert.equal((await check('/api/ready', 'unexpected.invalid')).status, 421);
assert.equal((await check('/api/workspaces')).status, 401);
assert.equal((await check('/collab')).status, 404);
const discovery = await check('/.well-known/oauth-protected-resource/mcp');
assert.equal(discovery.status, 200);
assert.equal(JSON.parse(discovery.body).resource, process.env.ORIGIN + '/mcp');
console.log('LAN root certificate · SHA-256', new X509Certificate(ca).fingerprint256);
