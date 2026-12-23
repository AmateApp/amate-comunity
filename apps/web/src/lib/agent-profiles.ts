import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { avatarImage, isPixelAvatar } from '@amate/db/avatar';
import { z } from 'zod';
import {
  AGENT_NAME_LIMIT, agentAppNameSql, agentImageSql, agentNameSql, agentProfiles, agentWebhooks, getDb, oauthClient, oauthConsent,
  oauthWorkspaceGrant, workspaces,
} from '@amate/db';
import { AppError } from './errors';
import type { Actor } from './service';

const name = z.string().trim().min(1).max(AGENT_NAME_LIMIT).refine(value => !/[\p{Cc}\p{Cf}]/u.test(value), 'Usa un nombre sin caracteres de control.');
const image = z.string().trim().max(2048).refine(value => {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}, 'La imagen debe ser una dirección https.');
/** `null` clears a field so the next source (declared name, then app name) shows again. */
const drawing = z.array(z.string().regex(/^[0-9a-f]{16}$/i)).length(16)
  .refine(rows => isPixelAvatar(rows.join('')), 'Dibuja al menos un píxel.');
export const agentProfileShape = {
  name: name.nullable().optional(), imageUrl: image.nullable().optional(), avatar: drawing.nullable().optional(),
};
const hasChanges = (input: object) => Object.values(input).some(value => value !== undefined);
const profile = z.strictObject(agentProfileShape);
const aliasInput = profile.omit({ avatar: true }).refine(hasChanges, 'Elige un cambio para el perfil.');
const agentProfileInput = profile
  .refine(hasChanges, 'Elige un cambio para el perfil.')
  .refine(input => !(input.avatar && input.imageUrl), 'Elige una imagen o un dibujo.')
  .transform(({ name, imageUrl, avatar }) => {
    if (avatar) return { name, imageUrl: avatarImage(avatar.join('')) };
    if (avatar === null && imageUrl === undefined) return { name, imageUrl: null };
    return { name, imageUrl };
  });

/** The agent states the name and picture it goes by on its own platform (for example a ChatGPT renamed «René»). */
export async function declareAgentProfile(actor: Actor, raw: unknown) {
  if (!actor.agentClientId) throw new AppError('forbidden', 'Solo un agente puede declarar su propio perfil.', 403);
  const input = agentProfileInput.parse(raw);
  const values = {
    ...(input.name !== undefined && { declaredName: input.name }),
    ...(input.imageUrl !== undefined && { declaredImage: input.imageUrl }),
  };
  await getDb().insert(agentProfiles).values({ clientId: actor.agentClientId, userId: actor.userId, ...values })
    .onConflictDoUpdate({ target: [agentProfiles.clientId, agentProfiles.userId], set: { ...values, updatedAt: new Date() } });
  return describeAgent(actor.agentClientId, actor.userId);
}

/** The person who authorized an agent may rename it in Amate; that alias wins over what the agent declares. */
export async function setAgentAlias(actor: Actor, clientId: string, raw: unknown) {
  if (actor.agentClientId) throw new AppError('forbidden', 'Un agente no puede renombrar otras conexiones.', 403);
  await ownConnection(actor.userId, clientId);
  const input = aliasInput.parse(raw);
  const values = {
    ...(input.name !== undefined && { aliasName: input.name }),
    ...(input.imageUrl !== undefined && { aliasImage: input.imageUrl }),
  };
  await getDb().insert(agentProfiles).values({ clientId, userId: actor.userId, ...values })
    .onConflictDoUpdate({ target: [agentProfiles.clientId, agentProfiles.userId], set: { ...values, updatedAt: new Date() } });
  return describeAgent(clientId, actor.userId);
}

export async function ownConnection(userId: string, clientId: string) {
  const [consent] = await getDb().select({ id: oauthConsent.id }).from(oauthConsent)
    .where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId))).limit(1);
  if (!consent) throw new AppError('not_found', 'No se encontró esa conexión de agente.', 404);
}

export async function describeAgent(clientId: string, userId: string) {
  const [row] = await getDb().select({
    name: agentNameSql(clientId, userId), image: agentImageSql(clientId, userId), appName: agentAppNameSql(clientId), appImage: oauthClient.icon,
    declaredName: agentProfiles.declaredName, declaredImage: agentProfiles.declaredImage, aliasName: agentProfiles.aliasName, aliasImage: agentProfiles.aliasImage,
  }).from(oauthClient).leftJoin(agentProfiles, and(eq(agentProfiles.clientId, oauthClient.clientId), eq(agentProfiles.userId, userId)))
    .where(eq(oauthClient.clientId, clientId));
  if (!row) throw new AppError('not_found', 'No se encontró esa conexión de agente.', 404);
  return {
    key: `agent:${clientId}:${userId}`, clientId, name: row.name.slice(0, 200), image: avatarImage(null, row.image),
    imageSource: row.aliasImage ? 'owner' : row.declaredImage ? 'agent' : 'app',
    app: { name: row.appName, image: avatarImage(null, row.appImage) },
    declared: { name: row.declaredName, image: avatarImage(null, row.declaredImage) },
    alias: { name: row.aliasName, image: avatarImage(null, row.aliasImage) },
  };
}

/** Agents this person authorized, with the workspaces each may use and its wake-up endpoints. Secrets are never returned. */
export async function listMyAgents(actor: Actor) {
  if (actor.agentClientId) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  const db = getDb();
  const rows = await db.select({ clientId: oauthConsent.clientId, workspaceIds: oauthWorkspaceGrant.workspaceIds, disabled: oauthClient.disabled })
    .from(oauthConsent).innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .leftJoin(oauthWorkspaceGrant, and(eq(oauthWorkspaceGrant.clientId, oauthConsent.clientId), eq(oauthWorkspaceGrant.userId, oauthConsent.userId)))
    .where(eq(oauthConsent.userId, actor.userId)).orderBy(asc(oauthConsent.clientId));
  const ids = [...new Set(rows.flatMap(row => row.workspaceIds ?? []))];
  const names = new Map(ids.length ? (await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(inArray(workspaces.id, ids))).map(row => [row.id, row.name]) : []);
  const hooks = rows.length ? await db.select().from(agentWebhooks).where(and(eq(agentWebhooks.userId, actor.userId),
    inArray(agentWebhooks.clientId, rows.map(row => row.clientId)), sql`(${agentWebhooks.expiresAt} is null or ${agentWebhooks.expiresAt} > now())`)) : [];
  return {
    agents: await Promise.all(rows.filter(row => !row.disabled).map(async row => ({
      ...await describeAgent(row.clientId, actor.userId),
      workspaces: (row.workspaceIds ?? []).filter(id => names.has(id)).map(id => ({ id, name: names.get(id)! })),
      webhooks: hooks.filter(hook => hook.clientId === row.clientId).map(hook => ({
        id: hook.id, source: hook.source, format: hook.format, url: redactUrl(hook.url), events: hook.events, workspaceId: hook.workspaceId,
        hasToken: Boolean(hook.token), expiresAt: hook.expiresAt?.toISOString() ?? null, disabled: Boolean(hook.disabledAt),
        lastStatus: hook.lastStatus, lastDeliveryAt: hook.lastDeliveryAt?.toISOString() ?? null,
      })),
    }))),
  };
}
/** Trigger URLs can embed credentials in the path or query; show only enough to recognise the destination. */
export function redactUrl(value: string) {
  try {
    const url = new URL(value);
    const path = url.pathname.length > 24 ? url.pathname.slice(0, 20) + '…' : url.pathname;
    return url.origin + path + (url.search ? '?…' : '');
  } catch { return 'https://…'; }
}
