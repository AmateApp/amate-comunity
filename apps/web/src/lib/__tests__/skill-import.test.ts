import { zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { importSources, unzipPackage } from '../skills/importer';
import { skillContext } from '../scriba/skill-context';

const src = (paths: string[]) =>
  importSources({
    source: { kind: 'files', files: paths.map((path) => ({ path, content: 'abc', encoding: 'utf8' })) },
  });
it('rejects ambiguous or escaping paths, case collisions, symlinks, encrypted entries and inflated size', async () => {
  for (const paths of [['../SKILL.md'], ['a\\b'], ['a', 'a/t'], ['A/path', 'a/file'], ['a', 'a'], ['a/./b']])
    await expect(src(paths)).rejects.toMatchObject({ code: 'invalid_package' });
  const regular = Buffer.from(zipSync({ 'SKILL.md': Buffer.from('text') }));
  const central = regular.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const symlink = Buffer.from(regular);
  symlink.writeUInt32LE((0xa1ff << 16) >>> 0, central + 38);
  await expect(unzipPackage(symlink)).rejects.toMatchObject({ code: 'invalid_package' });
  const encrypted = Buffer.from(regular);
  encrypted.writeUInt16LE(1, central + 8);
  await expect(unzipPackage(encrypted)).rejects.toMatchObject({ code: 'invalid_package' });
  await expect(unzipPackage(Buffer.from(zipSync({ big: Buffer.alloc(200000) })))).rejects.toMatchObject({
    code: 'file_limit',
  });
  expect(await src(['a/SKILL.md', 'b/SKILL.md'])).toEqual({ candidates: ['a', 'b'] });
});
it('marks a skill loaded only after all content and manifest ranges and coalesces confirmed repeats', () => {
  const deliver = skillContext(100);
  const page = {
    skillId: 's',
    documentId: 'd',
    packageRevision: 'r',
    path: 'SKILL.md',
    offset: 0,
    nextOffset: 5,
    total: 10,
    manifestOffset: 0,
    nextManifestOffset: 1,
    fileCount: 2,
    complete: false,
  };
  const read = (changes: Record<string, unknown>) => JSON.parse(deliver(JSON.stringify({ ...page, ...changes })));
  expect(
    read({ offset: 5, nextOffset: null, manifestOffset: 1, nextManifestOffset: null, complete: true }).loaded,
  ).toBe(false);
  expect(read({}).loaded).toBe(false);
  expect(read({ offset: 5, nextOffset: null, manifestOffset: 1, nextManifestOffset: null }).loaded).toBe(true);
  expect(read({}).alreadyInContext).toBe(true);
  expect(read({ packageRevision: 'next' }).loaded).toBe(false);
  expect(read({ total: 999 }).code).toBe('skill_context_limit');
});
