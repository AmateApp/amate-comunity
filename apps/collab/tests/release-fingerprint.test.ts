import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeReleaseFingerprint, releaseRoot } from '../src/release-fingerprint';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function checkout(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'amate-fingerprint-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const base = {
  'package.json': '{}', 'pnpm-lock.yaml': 'lock', 'apps/collab/src/index.ts': 'server', 'packages/db/src/schema.ts': 'schema',
  'packages/editor/src/index.ts': 'editor', 'apps/web/src/page.tsx': 'web', 'README.md': 'docs',
};

describe('Huella de la release de colaboración', () => {
  it('es estable y no cambia con archivos que no entran en la imagen', () => {
    const reference = computeReleaseFingerprint(checkout(base));
    expect(computeReleaseFingerprint(checkout(base))).toBe(reference);
    expect(computeReleaseFingerprint(checkout({
      ...base, 'apps/web/src/page.tsx': 'otra web', 'README.md': 'otra doc', 'tests/e2e/x.spec.ts': 'test',
      'apps/collab/tests/auth.test.ts': 'test', 'packages/db/tests/roles.test.ts': 'test', 'packages/editor/tests/documents.test.ts': 'test',
      'apps/collab/vitest.config.ts': 'config', 'packages/db/vitest.config.ts': 'config', 'packages/editor/vitest.config.ts': 'config',
      'packages/db/src/roles.test.ts': 'unit test next to its implementation',
      'apps/collab/node_modules/x/index.js': 'dep', 'packages/db/.env.local': 'SECRET=1', 'apps/collab/tsconfig.tsbuildinfo': '{}',
    }))).toBe(reference);
  });

  it('cambia con el código de colaboración, los paquetes compartidos, las dependencias y las licencias', () => {
    const reference = computeReleaseFingerprint(checkout(base));
    for (const change of <Record<string, string>[]>[
      { 'apps/collab/src/index.ts': 'server v2' }, { 'packages/db/src/schema.ts': 'schema v2' },
      { 'packages/editor/src/index.ts': 'editor v2' }, { 'pnpm-lock.yaml': 'lock v2' }, { 'packages/db/migrations/0099.sql': 'select 1' },
      { 'LICENSE': 'updated terms' }, { 'NOTICE.md': 'updated notices' },
    ]) expect(computeReleaseFingerprint(checkout({ ...base, ...change }))).not.toBe(reference);
  });

  it('distingue el nombre de los archivos, no solo su contenido', () => {
    const renamed = { ...base, 'apps/collab/src/other.ts': 'x' };
    expect(computeReleaseFingerprint(checkout(renamed))).not.toBe(computeReleaseFingerprint(checkout({ ...base, 'apps/collab/src/another.ts': 'x' })));
  });

  it('rechaza un directorio sin fuentes de colaboración', () => {
    expect(() => computeReleaseFingerprint(checkout({ 'package.json': '{}' }))).toThrow('No collaboration sources');
  });

  it('coincide entre el repositorio y una copia con solo las entradas de la imagen', () => {
    const image = mkdtempSync(join(tmpdir(), 'amate-image-'));
    roots.push(image);
    for (const input of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', 'tsconfig.base.json', 'LICENSE', 'NOTICE.md', 'packages/db', 'packages/editor', 'apps/collab']) {
      cpSync(join(releaseRoot, input), join(image, input), { recursive: true, filter: source => !source.includes('node_modules') });
    }
    expect(computeReleaseFingerprint(image)).toBe(computeReleaseFingerprint(releaseRoot));
  });
});
