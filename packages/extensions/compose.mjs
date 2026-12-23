// Build-time API v1. Only run with trusted sources. Produces a separate tree
// without a Git remote, the source history, dependencies or operator secrets.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function compose({ api, name, source }, output) {
  if (api !== 1 || !name || !output || !existsSync('packages/extensions/compose.mjs')) throw new Error('Incompatible extension or missing destination');
  const dest = resolve(output);
  mkdirSync(dest, { mode: 0o700 });
  const tree = execFileSync('git', ['archive', '--format=tar', 'HEAD'], {maxBuffer: 128 * 1024 * 1024});
  execFileSync('tar', ['xf', '-', '-C', dest], { input: tree });
  cpSync(source, dest, { recursive: true });
  writeFileSync(resolve(dest, 'EXTENSION'), name + '\n');
  return dest;
}
