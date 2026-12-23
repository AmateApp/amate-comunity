import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import {
  closeDb,
  documents,
  documentShares,
  skillBlobs,
  supportStorage,
  fileHash,
  getDb,
  packageTree,
  skillProjections,
  user,
  workspaceMembers,
  workspaces,
} from '@amate/db';
import { DOCUMENT_FIELD, EDITOR_PROTOCOL_VERSION, readDocument } from '@amate/editor';
import { startCollaborationServer } from '../../apps/collab/src';
import { loadDocument } from '../../apps/collab/src/persistence';
import {
  importSkill,
  listSkills,
  readSkill,
  registerSkill,
  setSkillEnabled,
  updateSkillFile,
  validateSkill,
} from '../../apps/web/src/lib/skills';
import { captureSkill } from '../../apps/web/src/lib/skills/catalog';
import { unzipPackage } from '../../apps/web/src/lib/skills/importer';
import { connectScriba } from '../../apps/web/src/lib/scriba/mcp';
import { checkProjectLinks } from '../../apps/web/src/lib/skills/project-links';
import { service } from '../../apps/web/src/lib/service';
import { callCollaboration, collaborationToken } from '../../apps/web/src/lib/collaboration';

const db = getDb(),
  ws = randomUUID(),
  outsider = { userId: randomUUID() },
  owner = { userId: randomUUID() },
  viewer = { userId: randomUUID() };
let server: Awaited<ReturnType<typeof startCollaborationServer>>;
beforeAll(async () => {
  vi.stubEnv('PORT', '0');
  vi.stubEnv('REDIS_URL', '');
  for (const actor of [owner, viewer, outsider])
    await db.insert(user).values({ id: actor.userId, name: 'Skills QA', email: actor.userId + '@example.invalid' });
  await db.insert(workspaces).values({ id: ws, name: 'Skills QA', createdBy: owner.userId });
  await db.insert(workspaceMembers).values([
    { workspaceId: ws, ...owner, role: 'admin' },
    { workspaceId: ws, ...viewer, role: 'viewer' },
  ]);
  server = await startCollaborationServer({ handleSignals: false });
  vi.stubEnv('COLLABORATION_HTTP_URL', 'http://127.0.0.1:' + (server.server.address() as AddressInfo).port);
});
afterAll(async () => {
  await server?.stop();
  await getDb().delete(workspaces).where(eq(workspaces.id, ws));
  for (const actor of [owner, viewer, outsider]) await getDb().delete(user).where(eq(user.id, actor.userId));
  await closeDb();
  vi.unstubAllEnvs();
});

it('installs the 25 original ICM files atomically, syncs both writers and restores a Yjs snapshot', async () => {
  const zip = await readFile('tests/fixtures/skills/icm-architect-8bc2f56.zip');
  expect(fileHash(zip)).toBe('3dcb0eb42d3ace4a600fe0b51e09f1c60eb1ea491ebd335514aa8d66f1a42936');
  const upstream = await unzipPackage(zip);
  const input = {
    workspaceId: ws,
    parentId: null,
    enabled: true,
    operationId: randomUUID(),
    source: { kind: 'zip' as const, base64: zip.toString('base64') },
  };
  const saved = await importSkill(owner, input);
  if (!('skillId' in saved)) throw new Error('missing install');
  expect(saved.fileCount).toBe(25);
  expect(await importSkill(owner, input)).toEqual(saved);
  const skillId = saved.skillId,
    id = saved.documentId!;
  const first = await readSkill(owner, { skillId, offset: 0 });
  expect(first.valid).toBe(true);
  expect(JSON.stringify(first).length).toBeLessThan(24000);
  const capture = await captureSkill(owner, skillId, first.packageRevision);
  const files = await unzipPackage(capture.bytes);
  expect(files.size).toBe(25);
  for (const [path, bytes] of upstream)
    expect(fileHash(files.get('icm-architect/' + path.split('/').slice(1).join('/'))!)).toBe(fileHash(bytes));
  await expect(readSkill(viewer, { skillId, offset: 0 })).rejects.toMatchObject({ status: 403 });
  const current = await service.readDocument(owner, id);
  const { identity } = await (await import('../../apps/web/src/lib/service')).documentAccess(owner, id, 'editor');
  const snapshot = await callCollaboration<{ id: string }>(identity, 'snapshot', { reason: 'manual' });
  // A browser Yjs update goes through the same durable path as an offline merge.
  const next = new Y.Doc();
  let durable = '';
  const provider = new HocuspocusProvider({
    name: id,
    document: next,
    token: await collaborationToken(identity),
    url: process.env.COLLABORATION_HTTP_URL!.replace('http:', 'ws:') + '/?editorProtocol=' + EDITOR_PROTOCOL_VERSION,
    onStateless({ payload }) {
      const message = JSON.parse(payload);
      if (message.type === 'durable') durable = message.revision;
    },
  });
  await vi.waitFor(() => expect(provider.isSynced).toBe(true));
  const properties = next.getXmlFragment(DOCUMENT_FIELD).get(0) as Y.XmlElement;
  const yaml = properties.get(0) as Y.XmlText;
  const at = yaml.toString().indexOf('Design a process');
  next.transact(() => yaml.insert(at, 'Updated '));
  try {
    await vi.waitFor(() => expect(durable).toBe(readDocument(next).revision));
  } finally {
    provider.destroy();
    next.destroy();
  }
  const edited = await readSkill(owner, { skillId, offset: 0 });
  expect(edited.revision).not.toBe(current.revision);
  expect(edited.content).toContain('description: Updated ');
  expect(
    (await listSkills(owner, { workspaceId: ws, includeInactive: false, offset: 0 })).skills[0]?.description,
  ).toMatch(/^Updated /);
  await expect(
    readSkill(owner, { skillId, expectedPackageRevision: first.packageRevision, offset: 0 }, 'scripts/index.py'),
  ).rejects.toMatchObject({ code: 'conflict' });
  const code = await readSkill(
    owner,
    { skillId, expectedPackageRevision: edited.packageRevision, offset: 0 },
    'scripts/index.py',
  );
  const change = {
    skillId,
    expectedPackageRevision: edited.packageRevision,
    expectedRevision: code.revision,
    file: { path: code.path, encoding: 'utf8' as const, content: '# edited\n' },
    operationId: randomUUID(),
  };
  if (!change.expectedRevision) throw new Error('missing revision');
  const updated = await updateSkillFile(owner, change);
  expect((await updateSkillFile(owner, change)).revision).toBe(updated.revision);
  expect((await service.readDocument(owner, code.documentId)).markdown).toBe('# edited\n');
  await expect(updateSkillFile(owner, { ...change, operationId: randomUUID() })).rejects.toMatchObject({
    code: 'conflict',
  });
  await service.restoreVersion(owner, id, snapshot.id, edited.revision!);
  const restored = await readSkill(owner, { skillId, offset: 0 });
  expect(restored.revision).toBe(current.revision);
  expect(restored.content).toEqual(first.content);
  const renamed = await service.updateDocument(owner, {
    id: code.documentId,
    title: 'new.py',
    expectedRevision: 0,
    operationId: randomUUID(),
  });
  expect(renamed.title).toBe('new.py');
  const after = await validateSkill(owner, { skillId, offset: 0 });
  expect(after.packageRevision).not.toBe(restored.packageRevision);
  await expect(
    readSkill(owner, { skillId, expectedPackageRevision: after.packageRevision, offset: 0 }, code.path),
  ).rejects.toMatchObject({ code: 'not_found' });
  await setSkillEnabled(owner, {
    skillId,
    expectedPackageRevision: after.packageRevision,
    enabled: false,
    operationId: randomUUID(),
  });
  expect((await listSkills(owner, { workspaceId: ws, includeInactive: false, offset: 0 })).skills).toHaveLength(0);
  // A mirror from another revision or codec is rebuilt from the live document, never served.
  await db
    .update(skillProjections)
    .set({ sourceRevision: 'stale', raw: Buffer.from('obsolete'), hash: fileHash('obsolete') })
    .where(eq(skillProjections.documentId, id));
  expect(await readSkill(owner, { skillId, offset: 0 })).toMatchObject({
    content: restored.content,
    revision: restored.revision,
    hash: restored.hash,
  });
  await db.update(skillProjections).set({ codecVersion: 0, originalCanonical: 'older codec' });
  const listed = await listSkills(owner, { workspaceId: ws, includeInactive: true, offset: 0 });
  expect(listed.skills.map((skill) => skill.status)).toEqual([undefined]);
  const rebuilt = await unzipPackage((await captureSkill(owner, skillId)).bytes);
  for (const [path, bytes] of upstream) {
    const name = path.split('/').slice(1).join('/');
    if (name !== 'scripts/index.py') expect(fileHash(rebuilt.get('icm-architect/' + name)!)).toBe(fileHash(bytes));
  }
  // Without the collaboration owner the state is explicit.
  await db.update(skillProjections).set({ sourceRevision: 'stale' }).where(eq(skillProjections.documentId, id));
  const collaboration = process.env.COLLABORATION_HTTP_URL!;
  vi.stubEnv('COLLABORATION_HTTP_URL', 'http://127.0.0.1:9');
  await expect(readSkill(owner, { skillId, offset: 0 })).rejects.toMatchObject({ code: 'projection_unavailable' });
  vi.stubEnv('COLLABORATION_HTTP_URL', collaboration);
}, 60_000);

it('registers real pages and rolls back a rejected import', async () => {
  const folder = await service.createDocument(owner, { workspaceId: ws, title: 'Working folder', kind: 'folder' });
  const page = await service.createDocument(owner, {
    workspaceId: ws,
    parentId: folder.id,
    title: 'SKILL.md',
    markdown: '---\nname: test\ndescription: Test\n---\n\n# Test',
  });
  const code = await service.createDocument(owner, {
    workspaceId: ws,
    parentId: folder.id,
    title: 'sample.py',
    markdown: 'hello',
  });
  const registration = { folderId: folder.id, expectedRevision: 0, operationId: randomUUID(), enabled: false };
  const registered = await registerSkill(owner, registration);
  expect(await registerSkill(owner, registration)).toEqual(registered);
  expect(registered.documentId).toBe(page.id);
  expect((await packageTree(db, ws, folder.id)).find((f) => f.id === code.id)?.format).toBe('code');
  const doc = await loadDocument(code.id);
  try {
    expect(readDocument(doc).markdown).toBe('hello');
  } finally {
    doc.destroy();
  }
  const starting = (await service.listDocuments(owner, ws)).length;
  await expect(
    importSkill(owner, {
      workspaceId: ws,
      parentId: null,
      enabled: true,
      operationId: randomUUID(),
      source: {
        kind: 'files',
        files: [
          { path: 'SKILL.md', encoding: 'utf8', content: '# test' },
          { path: '../secret', encoding: 'utf8', content: 'oops' },
        ],
      },
    }),
  ).rejects.toMatchObject({ code: 'invalid_package' });
  expect((await service.listDocuments(owner, ws)).length).toBe(starting);
});

it('keeps invalid drafts current, pages Unicode safely and checks grants on each file', async () => {
  const source = '---\nname: acl-skill\ndescription: Private procedure\n---\n\n' + '雪🌿"'.repeat(7000);
  const installed = await importSkill(owner, {
    workspaceId: ws,
    parentId: null,
    enabled: true,
    operationId: randomUUID(),
    source: {
      kind: 'files',
      files: [
        { path: 'SKILL.md', encoding: 'utf8', content: source },
        { path: 'private.json', encoding: 'utf8', content: '{"one":1}' },
      ],
    },
  });
  if (!('skillId' in installed)) throw new Error('missing installation');
  const skillId = installed.skillId,
    id = installed.documentId!;
  await db.insert(documentShares).values({
    id: randomUUID(),
    workspaceId: ws,
    documentId: id,
    userId: outsider.userId,
    email: outsider.userId + '@example.invalid',
    createdBy: owner.userId,
    role: 'reader',
  });
  expect((await service.readDocument(outsider, id)).markdown).toBe(source);
  expect((await listSkills(outsider, { workspaceId: ws, includeInactive: true, offset: 0 })).skills).toEqual([]);
  await expect(readSkill(outsider, { skillId, offset: 0 }, 'private.json')).rejects.toMatchObject({ status: 404 });
  await expect(
    readSkill({ ...owner, allowedWorkspaceIds: [randomUUID()] }, { skillId, offset: 0 }),
  ).rejects.toMatchObject({ status: 404 });
  let page = await readSkill(owner, { skillId, offset: 0 }),
    raw = page.content;
  expect(page.complete).toBe(false);
  while (page.nextOffset !== null) {
    page = await readSkill(owner, {
      skillId,
      offset: page.nextOffset,
      manifestOffset: page.fileCount,
      expectedPackageRevision: page.packageRevision,
    });
    expect(JSON.stringify(page).length).toBeLessThan(24000);
    raw += page.content;
  }
  expect(raw).toBe(source);
  const changed = source.replace('name: acl-skill', 'name: [');
  await service.editDocument(owner, {
    id,
    expectedRevision: page.revision!,
    markdown: changed,
    operationId: randomUUID(),
  });
  const invalid = await validateSkill(owner, { skillId, offset: 0 });
  expect(invalid.valid).toBe(false);
  expect((await readSkill(owner, { skillId, offset: 0 })).content).toContain('name: [');
  await expect(readSkill(owner, { skillId, offset: 0, forUse: true })).rejects.toMatchObject({
    code: 'skill_ineligible',
  });
  expect(
    (await listSkills(owner, { workspaceId: ws, includeInactive: false, offset: 0 })).skills.map((s) => s.skillId),
  ).not.toContain(skillId);
  await db.delete(documentShares).where(eq(documentShares.userId, outsider.userId));
  await expect(service.readDocument(outsider, id)).rejects.toMatchObject({ status: 404 });
});

it('charges immutable binary resources, restores their bytes, and releases them at purge', async () => {
  const used = async () =>
    (await db.select().from(supportStorage).where(eq(supportStorage.workspaceId, ws)))[0]!.usedBytes;
  const before = await used(),
    data = Buffer.from([0, 128, 1, 255]);
  const installed = await importSkill(owner, {
    workspaceId: ws,
    parentId: null,
    enabled: true,
    operationId: randomUUID(),
    source: {
      kind: 'files',
      files: [
        {
          path: 'SKILL.md',
          encoding: 'utf8',
          content: '---\nname: images\ndescription: Image\n---\n\n![test](logo.png)',
        },
        { path: 'logo.png', encoding: 'base64', content: data.toString('base64') },
      ],
    },
  });
  if (!('skillId' in installed)) throw new Error('missing installation');
  const skillId = installed.skillId;
  const initial = await validateSkill(owner, { skillId, offset: 0 });
  expect(initial.valid).toBe(true);
  const file = await readSkill(
    owner,
    { skillId, offset: 0, expectedPackageRevision: initial.packageRevision },
    'logo.png',
  );
  const costs = await used();
  expect(costs).toBeGreaterThan(before + data.length);
  const snapshot = (await service.listVersions(owner, file.documentId))[0]!;
  const change = await updateSkillFile(owner, {
    skillId,
    expectedRevision: file.revision,
    expectedPackageRevision: initial.packageRevision,
    operationId: randomUUID(),
    file: { path: file.path, encoding: 'base64', content: Buffer.from([0, 20, 30]).toString('base64') },
  });
  await service.restoreVersion(owner, file.documentId, snapshot.id, change.revision!);
  expect((await readSkill(owner, { skillId, offset: 0 }, file.path)).content).toBe(data.toString('base64'));
  const folder = await service.readDocument(owner, skillId);
  await service.deleteDocument(owner, {
    id: skillId,
    expectedRevision: folder.metadataRevision,
    operationId: randomUUID(),
  });
  await expect(captureSkill(owner, skillId)).rejects.toMatchObject({ status: 404 });
  const [trash] = await db.select({ revision: documents.revision }).from(documents).where(eq(documents.id, skillId));
  await service.recoverDocument(
    owner,
    { id: skillId, expectedRevision: trash!.revision, operationId: randomUUID() },
    true,
  );
  expect(await db.select().from(skillBlobs).where(eq(skillBlobs.documentId, file.documentId))).toHaveLength(0);
  expect(await used()).toBe(before);
});

it('uses Amber’s member MCP tools to create a visible ICM project and read it from a fresh conversation', async () => {
  const run = async <T>(
    member: Awaited<ReturnType<typeof connectScriba>>,
    name: string,
    input: Record<string, unknown>,
  ) => {
    const execute = member.tools[name]?.execute;
    if (!execute) throw new Error('missing tool ' + name);
    return JSON.parse((await execute(input, { toolCallId: randomUUID(), messages: [], context: {} })) as string) as T;
  };
  const chat = await connectScriba(owner.userId, ws, 'admin', new AbortController().signal);
  let project: string, entry: string;
  try {
    const zip = await readFile('tests/fixtures/skills/icm-architect-8bc2f56.zip');
    const installed = await run<{ skillId: string; fileCount: number }>(chat, 'import_skill', {
      parentId: null,
      enabled: true,
      source: { kind: 'zip', base64: zip.toString('base64') },
    });
    expect(installed.fileCount).toBe(25);
    let page = await run<{
      packageRevision: string;
      nextOffset: number | null;
      nextManifestOffset: number | null;
      total: number;
      fileCount: number;
      loaded: boolean;
    }>(chat, 'read_skill', { skillId: installed.skillId, forUse: true });
    while (!page.loaded)
      page = await run<typeof page>(chat, 'read_skill', {
        skillId: installed.skillId,
        forUse: true,
        expectedPackageRevision: page.packageRevision,
        offset: page.nextOffset ?? page.total,
        manifestOffset: page.nextManifestOffset ?? page.fileCount,
      });
    project = (
      await run<{ id: string }>(chat, 'create_document', { parentId: null, kind: 'folder', title: 'Review project' })
    ).id;
    for (const [title, markdown] of [
      ['AGENTS.md', '# Review\n\n[Contract](CONTEXT.md)'],
      ['CONTEXT.md', '# Contract\n\nReview the input and record the check.'],
    ]) {
      const file = await run<{ id: string; sections: { id: string; hash: string }[] }>(chat, 'create_document', {
        parentId: project,
        kind: 'page',
        title,
        fileFormat: 'markdown',
      });
      await run(chat, 'edit_section', {
        id: file.id,
        sectionId: 'preamble',
        expectedHash: file.sections[0]!.hash,
        markdown,
      });
      if (title === 'AGENTS.md') entry = file.id;
    }
  } finally {
    await chat.close();
  }
  const current = await service.readDocument(owner, entry!);
  await service.editDocument(owner, {
    id: entry!,
    expectedRevision: current.revision,
    markdown: current.markdown + '\n\nReviewed by a person.',
    operationId: randomUUID(),
  });
  const other = await connectScriba(owner.userId, ws, 'admin', new AbortController().signal);
  try {
    expect((await run<{ markdown: string }>(other, 'read_document', { id: entry! })).markdown).toContain(
      'Reviewed by a person.',
    );
    const checks = await checkProjectLinks(owner, { folderId: project!, offset: 0 });
    expect(checks.checks.map((c) => [c.links, c.broken])).toContainEqual([1, 0]);
    expect(checks.scriptsExecuted).toBe(0);
  } finally {
    await other.close();
  }
});

it('follows tree moves and file identity, and closes clients with an older editor schema', async () => {
  const installed = await importSkill(owner, {
    workspaceId: ws,
    parentId: null,
    operationId: randomUUID(),
    enabled: true,
    source: {
      kind: 'files',
      files: [
        {
          path: 'SKILL.md',
          content: '---\nname: tree-test\ndescription: Tree\n---\n\n[Code](code.py)',
          encoding: 'utf8',
        },
      ],
    },
  });
  if (!('skillId' in installed)) throw new Error('missing installation');
  const skillId = installed.skillId;
  const ordinary = await service.createDocument(owner, { workspaceId: ws, title: 'code.py', markdown: 'sample()' });
  await service.moveDocument(owner, {
    id: ordinary.id,
    parentId: skillId,
    expectedRevision: ordinary.metadataRevision,
    operationId: randomUUID(),
  });
  const pack = await validateSkill(owner, { skillId, offset: 0 });
  expect(pack.valid).toBe(true);
  const read = await readSkill(owner, { skillId, expectedPackageRevision: pack.packageRevision, offset: 0 }, 'code.py');
  expect(read.documentId).toBe(ordinary.id);
  expect(read.content).toBe('sample()');
  const current = await service.readDocument(owner, ordinary.id);
  await service.updateDocument(owner, {
    id: ordinary.id,
    title: 'renamed.py',
    expectedRevision: current.metadataRevision,
    operationId: randomUUID(),
  });
  await expect(
    readSkill(owner, { skillId, expectedPackageRevision: pack.packageRevision, offset: 0 }, 'code.py'),
  ).rejects.toMatchObject({ code: 'conflict' });
  const renamed = await validateSkill(owner, { skillId, offset: 0 });
  expect(renamed.diagnostics).toContainEqual({ path: 'SKILL.md', part: 'link', message: 'code.py', severity: 'error' });
  const { identity } = await (
    await import('../../apps/web/src/lib/service')
  ).documentAccess(owner, ordinary.id, 'editor');
  const oldDoc = new Y.Doc();
  let schemaError = '', closed = false;
  const oldClient = new HocuspocusProvider({
    name: ordinary.id,
    document: oldDoc,
    token: await collaborationToken(identity),
    url: process.env.COLLABORATION_HTTP_URL!.replace('http:', 'ws:') + '/?editorProtocol=7',
    onStateless: ({payload}) => {const message = JSON.parse(payload); if (message.type === 'save-error') schemaError = message.code;},
    onClose: () => { closed = true; },
  });
  try {
    await vi.waitFor(() => expect({closed,schemaError}).toEqual({closed:true,schemaError:'editor_version_mismatch'}));
    expect(oldDoc.getXmlFragment(DOCUMENT_FIELD).length).toBe(0);
  } finally {
    oldClient.destroy();
    oldDoc.destroy();
  }
  const rename = await service.readDocument(owner, ordinary.id);
  await service.moveDocument(owner, {
    id: ordinary.id,
    parentId: null,
    expectedRevision: rename.metadataRevision,
    operationId: randomUUID(),
  });
  await expect(readSkill(owner, { skillId, offset: 0 }, 'renamed.py')).rejects.toMatchObject({ status: 404 });
  expect((await service.readDocument(owner, ordinary.id)).markdown).toBe('sample()');
});
