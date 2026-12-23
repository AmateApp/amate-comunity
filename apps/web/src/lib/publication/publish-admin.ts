import { allowInternetPublishing } from '../installation-policy';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { hashPassword } from 'better-auth/crypto';
import { getDb, communitySites as sites, communityReleases as copies, documents, workspaces } from '@amate/db';
import { access, workspaceLock, type Actor } from '../service';
import { AppError, conflict } from '../errors';
import type { Tx } from '../usage/resources';
import { destination, destinations } from './site-access';
import { reviewGroup, type SiteSummary } from './publish-model';

const config = z.strictObject({
  action: z.literal('settings'), name: z.string().trim().min(1).max(100), description: z.string().trim().max(400),
  enabled: z.boolean(), comments: z.boolean(), indexing: z.boolean(), home: z.uuid().nullable(),
  logo: z.string().max(360000).nullable().optional(), password: z.string().min(12).max(128).nullable().optional(),
});
const itemChange = z.strictObject({
  action: z.enum(['snapshot', 'live', 'hide', 'reset']), id: z.uuid(),
  review: z.array(z.strictObject({ id: z.uuid(), stamp: z.string().max(100) })).optional(),
});
const change = z.strictObject({
  target: z.string().max(300), revision: z.uuid().nullable(),
  update: z.discriminatedUnion('action', [config, itemChange, z.strictObject({ action: z.literal('withdraw') })]),
});

async function logoImage(input: string) {
  if (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(input)) throw new AppError('logo', 'Elige un logo PNG, JPEG o WebP de hasta 256 KB.');
  const bytes = Buffer.from(input.split(',')[1], 'base64');
  if (bytes.length > 262144) throw new AppError('logo', 'Elige un logo PNG, JPEG o WebP de hasta 256 KB.');
  const { default: sharp } = await import('sharp');
  try {
    const image = sharp(bytes, { limitInputPixels: 4_000_000 });
    if (!['png','jpeg','webp'].includes((await image.metadata()).format)) throw new Error();
    const resized = await image.resize(192, 192, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
    return 'data:image/webp;base64,' + resized.toString('base64');
  } catch { throw new AppError('logo', 'Elige un logo PNG, JPEG o WebP de hasta 256 KB.'); }
}

async function read(tx: Tx, workspaceId: string, key: string): Promise<SiteSummary> {
  const target = destination(workspaceId, key);
  const [workspace] = await tx.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const existing = await tx.select().from(sites).where(eq(sites.workspaceId, workspaceId));
  const site = existing.find(row => row.target === key);
  const items = await tx.select({
    id: documents.id, title: documents.title, parentId: documents.parentId, kind: documents.kind,
    excerpt: sql<string>`left(${documents.searchText}, 180)`,
    stamp: sql<string>`encode(sha256(convert_to(jsonb_build_array(${documents.title}, ${documents.navigationLabel}, ${documents.parentId}, ${documents.searchText})::text, 'UTF8')), 'hex')`,
    rootId: sql<string | null>`case when not ${copies.hidden} then ${copies.rootId} end`,
    version: sql<number | null>`case when not ${copies.hidden} then ${copies.version} end`,
    pending: sql<boolean>`coalesce(not ${copies.hidden} and ${copies.version} > 0 and
       (${copies.title}, ${copies.markdown}, ${copies.navigationLabel}) is distinct from
       (${documents.title}, ${documents.searchText}, ${documents.navigationLabel}), false)`,
    fixedPrivate: sql<boolean>`${documents.publication} = 'private'`,
    excluded: sql<boolean>`coalesce(${copies.hidden}, ${documents.publication} = 'private')`,
  }).from(documents).leftJoin(copies, and(eq(copies.siteId, site?.id ?? ''), eq(copies.documentId, documents.id)))
    .where(and(eq(documents.workspaceId, workspaceId), sql`${documents.id} in (select document_id from support_public_tree(${workspaceId}))`))
    .orderBy(documents.title, documents.id);
  const home = site?.home && items.some(i => i.rootId && i.id === site.home) ? site.home : null;
  return { target, name: site?.name ?? workspace.name.slice(0, 100), description: site?.description ?? '', logo: site?.logo ?? null, home,
    enabled: site?.enabled ?? !target.internet, revision: site?.revision ?? null, protected: Boolean(site?.passwordHash),
    indexing: site?.indexing ?? false, comments: site?.comments ?? false, items,
    url: target.origin + '/help/' + workspaceId, otherSites: existing.filter(s => s.target !== key).length };
}

export async function managePublication(actor: Actor, workspaceId: string, key?: string, raw?: unknown) {
  if (actor.allowedWorkspaceIds || actor.agentClientId) throw new AppError('forbidden', 'Acceso denegado.', 403);
  const edit = raw === undefined ? undefined : change.parse(raw);
  const targets = destinations(workspaceId);
  const selected = edit?.target ?? key ?? targets[0].key;
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspaceId);
    await access(actor, workspaceId, 'admin', tx);
    const current = await read(tx, workspaceId, selected);
    if (!edit) return { ...current, targets };
    if (current.revision !== edit.revision) conflict('La publicación cambió. Vuelve a revisar el contenido.');
    const { update } = edit;
    if (current.target.internet && !allowInternetPublishing() &&
        (update.action === 'snapshot' || update.action === 'live' || (update.action === 'settings' && update.enabled)))
      throw new AppError('forbidden', 'Acceso denegado.', 403);
    if (update.action === 'withdraw') {
      await tx.delete(sites).where(eq(sites.workspaceId, workspaceId));
      return { ...await read(tx, workspaceId, selected), targets };
    }
    const [site] = current.revision
      ? await tx.select().from(sites).where(and(eq(sites.workspaceId, workspaceId), eq(sites.target, selected)))
      : await tx.insert(sites).values({ id: randomUUID(), target: selected, workspaceId, name: current.name,
          enabled: current.enabled, revision: randomUUID() }).returning();
    if (update.action === 'settings') {
      const { enabled, name, description, comments, indexing, home, logo, password } = update;
      if (home && !current.items.some(i => i.id === home && i.rootId && i.kind === 'page')) throw new AppError('home', 'Elige una página publicada.');
      const passwordHash = password === undefined ? site.passwordHash : password === null ? null : await hashPassword(password);
      await tx.update(sites).set({ enabled, name, description, home, passwordHash, revision: randomUUID(),
        logo: logo ? await logoImage(logo) : logo, comments: comments && !current.target.separate,
        indexing: indexing && current.target.internet && !passwordHash }).where(eq(sites.id, site.id));
    } else {
      const item = current.items.find(i => i.id === update.id);
      if (!item) throw new AppError('missing', 'No se encontró la página.', 404);
      if (update.action === 'hide' || update.action === 'reset') {
        const children = new Set([item.id]);
        for (const id of children) for (const i of current.items) if (i.parentId === id) children.add(i.id);
        const ids = current.items.filter(i => children.has(i.id) && i.rootId === item.rootId && i.rootId).map(i => i.id);
        if (ids.length) await tx.delete(copies).where(and(eq(copies.siteId, site.id), inArray(copies.documentId, ids)));
        await tx.delete(copies).where(and(eq(copies.siteId, site.id), eq(copies.documentId, item.id)));
        if (update.action === 'reset' && item.rootId) throw new AppError('input', 'Revisa los datos del formulario.');
        if (update.action === 'hide') await tx.insert(copies).values({ siteId: site.id, documentId: item.id,
          rootId: item.id, title: '', markdown: '', version: 0, hidden: true });
        if (site.home && ids.includes(site.home)) await tx.update(sites).set({ home: null }).where(eq(sites.id, site.id));
      } else {
        if (!site.enabled) throw new AppError('disabled', 'Activa este destino en Configuración → Publicación.', 403);
        const group = item.rootId && item.kind === 'page' ? [item] : reviewGroup(current.items, item.id).selected;
        if (!update.review || update.review.length !== group.length || group.some((i, n) =>
          i.id !== update.review![n].id || i.stamp !== update.review![n].stamp)) conflict('La publicación cambió. Vuelve a revisar el contenido.');
        const live = update.action === 'live';
        if (live && item.kind !== 'page') throw new AppError('invalid_kind', 'Elige una página de este espacio.');
        // Copy only the reviewed rows. A concurrent edit must never replace a reviewed draft.
        const ids = group.map(i => i.id);
        await tx.execute(sql`select id from documents where id in (${sql.join(ids.map(id => sql`${id}`), sql`,`)}) order by id for update`);
        const locked = await read(tx, workspaceId, selected);
        const stamps = new Map(locked.items.map(i => [i.id, i.stamp]));
        if (group.some(i => stamps.get(i.id) !== i.stamp)) conflict('La publicación cambió. Vuelve a revisar el contenido.');
        const rows = await tx.select({ id: documents.id, title: documents.title, markdown: documents.searchText,
          label: documents.navigationLabel }).from(documents).where(inArray(documents.id, ids));
        for (const row of rows) {
          const values = { title: row.title, markdown: live && row.id === item.id ? '' : row.markdown, navigationLabel: row.label,
            hidden: false, rootId: item.rootId ?? item.id, version: live && row.id === item.id ? 0 : 1 };
          await tx.insert(copies).values({ siteId: site.id, documentId: row.id, ...values })
            .onConflictDoUpdate({ target: [copies.siteId, copies.documentId],
              set: { ...values, version: values.version ? sql`${copies.version} + 1` : 0 } });
        }
      }
      await tx.update(sites).set({ revision: randomUUID() }).where(eq(sites.id, site.id));
    }
    return { ...await read(tx, workspaceId, selected), targets };
  });
}
