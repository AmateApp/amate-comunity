import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { getDb, notionConnections as connections } from '@amate/db';
import { z } from 'zod';
import { AppError } from '../errors';
import { access, workspaceLock } from '../service';
import type { Reader } from '../usage/resources';
import { seal, unseal, type Identity } from '../scriba/preferences';
import { exchangeToken, oauthAvailable, reconnect, withBearer } from './api';

const secret = z.object({ access: z.string().min(1), refresh: z.string().min(1).nullable(), notionWorkspaceId: z.uuid().optional() });
const member = (who: Identity) => and(eq(connections.workspaceId, who.workspaceId), eq(connections.userId, who.userId));
const scope = (who: Identity, id: string) => JSON.stringify(['notion', who.workspaceId, who.userId, id]);
const changed = () => new AppError('notion_changed', 'Cambió la conexión de Notion. Vuelve a abrir la importación.', 409);

export async function connectionStatus(who: Identity, db: Reader = getDb()) {
  await access(who, who.workspaceId, 'editor', db);
  const [connection] = await db.select({ id: connections.id, name: connections.name }).from(connections).where(member(who));
  return { oauth: oauthAvailable(), connection: connection ?? null };
}
export async function assertConnection(who: Identity, expected: string | null, db: Reader = getDb()) {
  const { connection } = await connectionStatus(who, db);
  if ((connection?.id ?? null) !== expected) throw changed();
}
export async function saveConnection(who: Identity, expected: string | null, name: string | null, tokens: z.infer<typeof secret>) {
  const id = randomUUID();
  const credentials = await seal(tokens, scope(who, id));
  return getDb().transaction(async tx => {
    await workspaceLock(tx, who.workspaceId);
    await assertConnection(who, expected, tx);
    const values = { id, name: name?.slice(0, 200) ?? null, credentials };
    await tx.insert(connections).values({ workspaceId: who.workspaceId, userId: who.userId, ...values })
      .onConflictDoUpdate({ target: [connections.workspaceId, connections.userId], set: values });
    return { id, name: values.name };
  });
}
export async function connectInternal(who: Identity, raw: unknown) {
  await assertConnection(who, null);
  const { token } = z.strictObject({ token: z.string().trim().min(1).max(2048).regex(/^[!-~]+$/) }).parse(raw);
  const data = z.object({ type: z.literal('bot'), bot: z.object({ workspace_name: z.string().nullish(), workspace_id: z.uuid().optional() }) })
    .parse(await withBearer(token, 'users/me'));
  return saveConnection(who, null, data.bot.workspace_name ?? null, { access: token, refresh: null, notionWorkspaceId: data.bot.workspace_id });
}
export async function disconnect(who: Identity, id: string) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, who.workspaceId);
    await assertConnection(who, id, tx);
    await tx.delete(connections).where(member(who));
    return { ok: true };
  });
}
export async function withNotion<T>(who: Identity, id: string, read: (token: string) => Promise<T>) {
  await access(who, who.workspaceId, 'editor');
  const owned = and(member(who), eq(connections.id, id));
  const [row] = await getDb().select().from(connections).where(owned);
  if (!row) throw changed();
  const context = scope(who, id);
  const initial = await unseal(row.credentials, context, secret);
  try { return await read(initial.access); }
  catch (error) {
    if (!(error instanceof AppError) || error.code !== 'notion_auth' || !initial.refresh) throw error;
  }
  // Notion rotates refresh tokens. A simultaneous search or read uses the winning refresh.
  const accessToken = await getDb().transaction(async tx => {
    await access(who, who.workspaceId, 'editor', tx);
    const [locked] = await tx.select().from(connections).where(owned).for('update');
    if (!locked) throw changed();
    const current = await unseal(locked.credentials, context, secret);
    if (locked.credentials !== row.credentials) return current.access;
    if (!current.refresh) throw reconnect();
    const next = await exchangeToken({ grant_type: 'refresh_token', refresh_token: current.refresh });
    if (next.workspace_id && current.notionWorkspaceId && next.workspace_id !== current.notionWorkspaceId) throw reconnect();
    const credentials = await seal({ access: next.access_token, refresh: next.refresh_token, notionWorkspaceId: next.workspace_id ?? current.notionWorkspaceId }, context);
    await tx.update(connections).set({ credentials }).where(owned);
    return next.access_token;
  });
  return read(accessToken);
}
