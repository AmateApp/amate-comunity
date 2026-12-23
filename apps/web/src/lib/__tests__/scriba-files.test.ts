import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import sharp from 'sharp';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { schema, getDb } from '@amate/db';
import { bindFiles, discardDraft, pruneScribaFiles, readPrivateFile, stageFile } from '../scriba/files';
import { filePage, prepareFile, unpackContent } from '../scriba/file-content';

const data = vi.hoisted(() => ({ db: undefined as unknown, bucket: new Map<string, Uint8Array>() }));
vi.mock('@amate/db', async original => ({ ...await original<typeof import('@amate/db')>(), getDb: () => data.db }));
vi.mock('../image-storage', () => ({
  putPrivateAsset: async (key: string, bytes: Uint8Array) => data.bucket.set(key, bytes),
  loadImage: async (key: string) => ({ statusCode: 200, stream: new Response(Uint8Array.from(data.bucket.get(key)!)).body }),
  deleteImageAssets: async (keys: string[]) => { for (const key of keys) data.bucket.delete(key); },
}));
const pg = new PGlite();
const db = drizzle(pg, { schema });
beforeAll(async () => {
  data.db = db;
  for (const name of (await readdir('packages/db/migrations')).filter(name => name.endsWith('.sql')).sort())
    await pg.exec(await readFile('packages/db/migrations/' + name, 'utf8'));
}, 60000);
afterAll(async () => { await pg.close(); });

it('reads Excel cell types and quoted CSV without changing row order', async () => {
  const excel = await prepareFile('inventario.xlsx', await readFile('tests/fixtures/scriba-inventario.xlsx'));
  expect(filePage(await unpackContent(excel.bytes))).toMatchObject({ sheet: 'Existencias', rows: [['Producto','Piezas'],['Tela azul',17],['Tela roja',24]], nextOffset: null });
  const csv = await prepareFile('datos.csv', Buffer.from('Título;Nota\r\n"Equipo; Norte";"Primera\nsegunda"'));
  expect(filePage(await unpackContent(csv.bytes), 1, 1)).toMatchObject({ rows: [['Equipo; Norte','Primera\nsegunda']] });
  await expect(prepareFile('foto.jpg', Buffer.from('texto'))).rejects.toMatchObject({ status: 415 });
  await expect(prepareFile('libro.xlsx', Buffer.from('no es un libro'))).rejects.toMatchObject({ status: 415 });
  await expect(prepareFile('datos.csv', Buffer.from(Array(140).fill('a').join(',')))).rejects.toMatchObject({ status: 413 });
});

it('shrinks photos and strips embedded metadata before supplying pixels to the model', async () => {
  const photo = await sharp({ create: { width: 2500, height: 1250, channels: 3, background: '#e5402e' } })
    .withExif({ IFD0: { Artist: 'Private camera owner' } }).jpeg({ quality: 100 }).toBuffer();
  expect((await sharp(photo).metadata()).exif).toBeDefined();
  const stored = await prepareFile('foto.jpeg', photo);
  expect(stored.bytes.length).toBeLessThan(photo.length);
  const metadata = await sharp(stored.bytes).metadata();
  expect(metadata).toMatchObject({ width: 1920, height: 960, format: 'jpeg' });
  expect(metadata.exif).toBeUndefined();
});

it('binds only the owner’s drafts in the same conversation and revokes bytes with the membership', async () => {
  const owner = { userId: randomUUID() }, other = { userId: randomUUID() }, w = randomUUID(), turn = randomUUID();
  for (const { userId } of [owner, other]) await db.insert(schema.user).values({ id: userId, name: 'QA', email: userId + '@example.test' });
  await db.insert(schema.workspaces).values({ id: w, name: 'QA', createdBy: owner.userId });
  for (const { userId } of [owner, other]) await db.insert(schema.workspaceMembers).values({ workspaceId: w, userId, role: 'admin' });
  const file = await stageFile(owner, w, 'default', 'notas.txt', Buffer.from('Información privada'));
  await db.insert(schema.scribaTurns).values({ id: turn, userId: owner.userId, workspaceId: w, requestId: randomUUID(), role: 'admin', question: 'Lee el adjunto' });
  const bind = (actor: typeof owner, conversation: string) => getDb().transaction(tx => bindFiles(tx, actor, w, conversation, turn, [file.id]));
  await expect(bind(other, 'default')).rejects.toMatchObject({ status: 404 });
  await expect(bind(owner, randomUUID())).rejects.toMatchObject({ status: 404 });
  await expect(bind(owner, 'default')).resolves.toEqual([file]);
  await expect(bind(owner, 'default')).rejects.toMatchObject({ status: 404 });
  await discardDraft(owner, w, 'default', file.id);
  expect(await unpackContent((await readPrivateFile(owner, w, 'default', file.id)).bytes)).toEqual({ text: 'Información privada' });
  await expect(readPrivateFile(other, w, 'default', file.id)).rejects.toMatchObject({ status: 404 });
  await expect(readPrivateFile(owner, w, randomUUID(), file.id)).rejects.toMatchObject({ status: 404 });
  await db.update(schema.workspaceMembers).set({ role: 'viewer' }).where(eq(schema.workspaceMembers.userId, owner.userId));
  await expect(readPrivateFile(owner, w, 'default', file.id)).rejects.toMatchObject({ status: 404 });
  await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, owner.userId));
  await db.insert(schema.workspaceMembers).values({ workspaceId: w, userId: owner.userId, role: 'admin' });
  await expect(readPrivateFile(owner, w, 'default', file.id)).rejects.toMatchObject({ status: 404 });
  expect(await pruneScribaFiles()).toBe(1);
  expect(data.bucket.size).toBe(0);
});
