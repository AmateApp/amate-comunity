import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Everything `apps/collab/Dockerfile` copies into the image. Keep this list in
 * sync with its COPY lines: if a file can change the running collaboration
 * service, it must be part of the fingerprint.
 */
export const COLLAB_RELEASE_INPUTS = [
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'tsconfig.base.json',
  'LICENSE', 'NOTICE.md', 'packages/db', 'packages/editor', 'apps/collab',
] as const;

// Union of .dockerignore and .vercelignore: none of these reach the image, and
// Vercel's checkout must hash exactly the same files as the Render build.
const IGNORED_DIRECTORIES = new Set(['node_modules', '.next', '.git', '.vercel', '.local', '.pnpm-store', 'test-results', 'playwright-report', 'coverage']);
// Keep the test-only paths identical to the root .dockerignore.
const TEST_PATHS = new Set(['apps/collab', 'packages/db', 'packages/editor'].flatMap(workspace => [
  workspace + '/tests', workspace + '/vitest.config.ts',
]));
const ignoredFile = (name: string) => name.startsWith('.env') || name.endsWith('.tsbuildinfo');

function collect(root: string, path: string, files: string[]) {
  const absolute = join(root, path);
  if (!existsSync(absolute)) return;
  if (statSync(absolute).isFile()) { files.push(path); return; }
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = path ? `${path}/${entry.name}` : entry.name;
    if (TEST_PATHS.has(child) || (child.startsWith('packages/db/') && child.endsWith('.test.ts'))) continue;
    if (entry.isDirectory()) {
      if (!IGNORED_DIRECTORIES.has(entry.name)) collect(root, child, files);
    } else if (entry.isFile() && !ignoredFile(entry.name)) files.push(child);
  }
}

/**
 * Content hash of the collaboration release inputs under `root` (repository
 * root, or `/app` inside the image). Two checkouts with the same fingerprint
 * run identical collaboration code, so a web-only change needs no new
 * collaboration release.
 */
export function computeReleaseFingerprint(root: string): string {
  const files: string[] = [];
  for (const input of COLLAB_RELEASE_INPUTS) collect(root, input, files);
  if (!files.includes('apps/collab/src/index.ts')) throw new Error(`No collaboration sources found under ${root}.`);
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    hash.update(file.split(sep).join('/')).update('\0');
    hash.update(createHash('sha256').update(readFileSync(join(root, file))).digest('hex')).update('\0');
  }
  return hash.digest('hex');
}

/** Repository root (or `/app` in the image), resolved from this file. */
export const releaseRoot = fileURLToPath(new URL('../../../', import.meta.url));
