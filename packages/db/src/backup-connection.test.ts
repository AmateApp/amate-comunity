import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const job = fileURLToPath(new URL('../backup-connection.mjs', import.meta.url));
const secret = randomUUID() + '#:/@';
const location = 'postgresql://owner:' + encodeURIComponent(secret) + '@db.example.org';
function run(url: string) {
  return spawnSync(process.execPath, [job], {
    encoding: 'utf8', env: { AMATE_DATABASE: 'external', AMATE_REMOTE_URL: url },
  });
}
it('preserves encoded credentials and the remote host for pg_dump', () => {
  const output = run(location + '/amate?sslmode=verify-full');
  expect(output.status).toBe(0);
  expect(output.stderr).toBe('');
  expect(output.stdout.split('\n')).toEqual(['db.example.org', '5432', 'amate', 'owner', secret, '']);
});
it.each(['/amate?sslmode=disable', '/db%0Auntrusted', ':6543/postgres'])('rejects unsafe backup destinations (%s)', path => {
  const output = run(location + path);
  expect(output.status).not.toBe(0);
  expect(output.stdout).toBe('');
  expect(output.stderr).not.toContain(secret);
  expect(output.stderr).not.toContain(encodeURIComponent(secret));
});
