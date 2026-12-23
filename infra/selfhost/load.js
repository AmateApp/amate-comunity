/* global __ENV */
import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';

// Supply sessions for consenting test accounts from the operator's own staging installation.
const users = JSON.parse(open(__ENV.FIXTURES || '/fixtures.json'));
const origin = __ENV.BASE_URL;
if (!origin || !users.length) throw new Error('Supply BASE_URL and a fixture file with staging sessions');
const peak = Number(__ENV.USERS || 20);
if (!Number.isInteger(peak) || peak < 1 || peak > users.length)
  throw new Error('One distinct session per virtual user is required');
export const options = {
  ...(__ENV.SMOKE === '1'
    ? { vus: peak, duration: '15s' }
    : {
        stages: [
          { duration: '1m', target: peak },
          { duration: '5m', target: peak },
          { duration: '1m', target: 0 },
        ],
      }),
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: ['p(95)<500'], checks: ['rate>0.99'] },
};
export default function () {
  const u = users[exec.vu.idInTest - 1];
  const options = { headers: { Cookie: u.cookie }, redirects: 0 };
  const requests = [
    ['/api/workspaces', 'workspaces'],
    ['/api/documents?workspaceId=' + encodeURIComponent(u.workspaceId), 'documents'],
    ['/api/documents/' + encodeURIComponent(u.documentId), 'document'],
  ];
  for (const [path, name] of requests) {
    const response = http.get(origin + path, { ...options, tags: { name } });
    check(response, {
      'authorized and readable': (r) =>
        r.status === 200 && (r.headers['Content-Type'] || '').includes('application/json'),
    });
    sleep(1 + Math.random() * 2);
  }
}
