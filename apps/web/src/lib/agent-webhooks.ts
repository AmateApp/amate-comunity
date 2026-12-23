import { appName } from './app-name';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { and, asc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  agentNameSql, agentWebhookDeliveries as deliveries, agentWebhookEvents, agentWebhooks as hooks, documentComments, documentTasks, documents,
  getDb, notifications, oauthWorkspaceGrant,
} from '@amate/db';
import { ownConnection } from './agent-profiles';
import { AppError } from './errors';
import { notificationLink } from './notification-types';
import { visibleNotification } from './notifications';
import type { Actor } from './service';

export type AgentWebhookEvent = typeof agentWebhookEvents[number];
const MAX_HOOKS_PER_IDENTITY = 20;
const MAX_BODY = 256 * 1024;
const leaseMs = 60_000;
const later = (ms: number) => new Date(Date.now() + ms);

/* ───────────────────────── signing (Standard Webhooks) ───────────────────────── */

export const newSecret = () => 'whsec_' + randomBytes(32).toString('base64');
const secretPattern = /^whsec_([A-Za-z0-9+/]+={0,2})$/;
export function secretBytes(secret: string) {
  const match = secret.match(secretPattern);
  const bytes = match ? Buffer.from(match[1], 'base64') : null;
  return bytes && bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
}
/** `v1,` + base64(HMAC-SHA256(id.timestamp.body)), keyed by the bytes after `whsec_`. */
export function sign(secret: string, id: string, timestamp: number, body: string) {
  const key = secretBytes(secret);
  if (!key) throw new Error('Invalid webhook secret');
  return 'v1,' + createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
}

/* ───────────────────────── outbound HTTP with SSRF protection ───────────────────────── */

const blocked = new BlockList();
for (const [network, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const)
  blocked.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96]] as const)
  blocked.addSubnet(network, prefix, 'ipv6');
export function isPublicAddress(address: string) {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  if (mapped) return isPublicAddress(mapped);
  const family = isIP(address);
  if (!family) return false;
  return !blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}
const allowPrivate = () => process.env.NODE_ENV !== 'production' && process.env.AMATE_WEBHOOK_ALLOW_PRIVATE === '1';
/** Resolves at connect time, so a DNS answer cannot switch to an internal address after a check. */
const safeLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    const list = (addresses as unknown as { address: string; family: number }[]);
    const usable = allowPrivate() ? list : list.filter(entry => isPublicAddress(entry.address));
    if (!usable.length) return callback(Object.assign(new Error('Destination is not a public address'), { code: 'EBLOCKED' }), '', 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof usable) => void)(null, usable);
    callback(null, usable[0].address, usable[0].family);
  });
};
export const webhookUrl = z.string().trim().max(2048).refine(value => {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return !isIP(host) || isPublicAddress(host) || allowPrivate();
  } catch { return false; }
}, 'Usa una dirección https pública, sin usuario ni contraseña.');

type PostResult = { status: number; body: string; error?: string };
/** One attempt, no redirects, bounded time and response size. */
export function postJson(url: string, headers: Record<string, string>, body: string, timeoutMs = 10_000): Promise<PostResult> {
  return new Promise(resolve => {
    let settled = false;
    const done = (result: PostResult) => { if (!settled) { settled = true; resolve(result); } };
    try {
      const request = httpsRequest(url, {
        method: 'POST', lookup: safeLookup, timeout: timeoutMs,
        headers: { 'content-type': 'application/json', 'user-agent': 'Amate-Webhooks/1', 'content-length': Buffer.byteLength(body).toString(), ...headers },
      }, response => {
        const chunks: Buffer[] = []; let size = 0;
        response.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 16_384) chunks.push(chunk); else response.destroy(); });
        response.on('end', () => done({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('error', () => done({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        response.on('close', () => done({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      request.on('timeout', () => { request.destroy(); done({ status: 0, body: '', error: 'timeout' }); });
      request.on('error', error => done({ status: 0, body: '', error: (error as NodeJS.ErrnoException).code ?? 'network' }));
      request.end(body);
    } catch { done({ status: 0, body: '', error: 'invalid_url' }); }
  });
}
let transport = postJson;
/** Tests replace the network; production always uses postJson. */
export function setWebhookTransport(next: typeof postJson | null) { transport = next ?? postJson; }
function signedHeaders(secret: string, id: string, body: string, subscriptionId?: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  return {
    'webhook-id': id, 'webhook-timestamp': String(timestamp), 'webhook-signature': sign(secret, id, timestamp, body),
    ...(subscriptionId && { 'x-mcp-subscription-id': subscriptionId }),
  };
}

/* ───────────────────────── endpoints configured by the person ───────────────────────── */

const events = z.array(z.enum(agentWebhookEvents)).min(1).max(agentWebhookEvents.length).transform(list => [...new Set(list)].sort());
export const webhookInput = z.strictObject({
  url: webhookUrl, format: z.enum(['standard', 'claude_routine']).default('standard'),
  token: z.string().trim().min(1).max(4096).nullable().optional(),
  events: events.default([...agentWebhookEvents]), workspaceId: z.string().min(1).max(200).nullable().optional(),
}).refine(input => input.format !== 'claude_routine' || input.token, { message: 'Pega el token de la tarea programada.', path: ['token'] });

async function grantedWorkspace(userId: string, clientId: string, workspaceId: string | null | undefined) {
  if (!workspaceId) return null;
  const [grant] = await getDb().select({ ids: oauthWorkspaceGrant.workspaceIds }).from(oauthWorkspaceGrant)
    .where(and(eq(oauthWorkspaceGrant.userId, userId), eq(oauthWorkspaceGrant.clientId, clientId)));
  if (!grant?.ids.includes(workspaceId)) throw new AppError('forbidden', 'Ese agente no tiene acceso a ese espacio.', 403);
  return workspaceId;
}
async function assertRoom(clientId: string, userId: string) {
  const [row] = await getDb().select({ count: sql<number>`count(*)::int` }).from(hooks)
    .where(and(eq(hooks.clientId, clientId), eq(hooks.userId, userId), or(isNull(hooks.expiresAt), gt(hooks.expiresAt, new Date()))));
  if ((row?.count ?? 0) >= MAX_HOOKS_PER_IDENTITY) throw new AppError('too_many_webhooks', 'Este agente ya tiene demasiados webhooks.', 400);
}

/** Only the person who authorized the agent can point it somewhere. The secret is shown once. */
export async function createWebhook(actor: Actor, clientId: string, raw: unknown) {
  if (actor.agentClientId) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  await ownConnection(actor.userId, clientId);
  const input = webhookInput.parse(raw);
  await assertRoom(clientId, actor.userId);
  const workspaceId = await grantedWorkspace(actor.userId, clientId, input.workspaceId);
  const secret = newSecret();
  const [row] = await getDb().insert(hooks).values({
    id: 'wh_' + randomUUID().replaceAll('-', ''), clientId, userId: actor.userId, source: 'manual', format: input.format,
    url: input.url, secret, token: input.token ?? null, events: input.events, workspaceId,
  }).returning({ id: hooks.id });
  return { id: row.id, secret };
}
export async function deleteWebhook(actor: Actor, id: string) {
  if (actor.agentClientId) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  const removed = await getDb().delete(hooks).where(and(eq(hooks.id, id), eq(hooks.userId, actor.userId))).returning({ id: hooks.id });
  if (!removed.length) throw new AppError('not_found', 'No se encontró el webhook.', 404);
  return { ok: true };
}
/** Sends a signed `ping` right away so the person can check the destination before real events flow. */
export async function testWebhook(actor: Actor, id: string) {
  const [hook] = await getDb().select().from(hooks).where(and(eq(hooks.id, id), eq(hooks.userId, actor.userId)));
  if (!hook || actor.agentClientId) throw new AppError('not_found', 'No se encontró el webhook.', 404);
  const eventId = 'msg_' + randomUUID().replaceAll('-', '');
  const data = { type: 'ping', message: `Prueba de webhook de ${appName}. No hace falta hacer nada.` };
  const result = await send(hook, eventId, 'ping', data, `${appName} · prueba de webhook (${eventId}). No hace falta hacer nada.`);
  await getDb().update(hooks).set({ lastStatus: describe(result), lastDeliveryAt: new Date() }).where(eq(hooks.id, hook.id));
  return { ok: result.status >= 200 && result.status < 300, status: result.status, ...(result.status === 0 && { error: result.error }) };
}
const describe = (result: PostResult) => result.status ? String(result.status) : result.error ?? 'network';

/* ───────────────────────── MCP Events extension (SEP-3415, webhook delivery) ───────────────────────── */

export const EVENTS_EXTENSION = 'io.modelcontextprotocol/events';
const eventDescriptions: Record<AgentWebhookEvent | 'inbox', string> = {
  inbox: `Any new item in your ${appName} inbox: mentions, replies to your comments, task assignments, due reminders and finished tasks you created.`,
  mention: 'Someone mentioned you in a page comment.',
  comment_reply: 'Someone replied to one of your comments.',
  task_assigned: 'A task was assigned to you.',
  task_reminder: 'A reminder you were assigned is due.',
  task_completed: 'Someone finished a task you created.',
};
const payloadSchema = {
  type: 'object',
  properties: {
    notificationId: { type: 'string' }, kind: { type: 'string', enum: [...agentWebhookEvents] }, workspaceId: { type: 'string' },
    documentId: { type: 'string' }, documentTitle: { type: 'string' }, commentId: { type: ['string', 'null'] }, taskId: { type: ['string', 'null'] },
    taskTitle: { type: ['string', 'null'] }, excerpt: { type: ['string', 'null'] }, from: { type: ['object', 'null'] }, url: { type: 'string' },
  },
  required: ['notificationId', 'kind', 'workspaceId', 'documentId', 'url'],
};
// Reveal delivery coverage to this connection without sharing endpoints or signing material.
export async function wakeSubscriptions(actor: Actor & { allowedWorkspaceIds: string[] }) {
  if (!actor.agentClientId) return [];
  return getDb().select({ source: hooks.source, workspaceId: hooks.workspaceId, events: hooks.events, expiresAt: hooks.expiresAt })
    .from(hooks).where(and(eq(hooks.userId, actor.userId), eq(hooks.clientId, actor.agentClientId), isNull(hooks.disabledAt),
      or(isNull(hooks.workspaceId), inArray(hooks.workspaceId, actor.allowedWorkspaceIds)),
      or(isNull(hooks.expiresAt), gt(hooks.expiresAt, new Date()))));
}

export function listEvents() {
  return {
    resultType: 'complete',
    events: (['inbox', ...agentWebhookEvents] as const).map(name => ({
      name, description: eventDescriptions[name], delivery: ['webhook'],
      inputSchema: { type: 'object', properties: { workspaceId: { type: 'string', description: 'Only events from this workspace.' } }, additionalProperties: false },
      payloadSchema,
    })),
  };
}
const eventName = z.enum(['inbox', ...agentWebhookEvents]);
const eventArguments = z.strictObject({ workspaceId: z.string().min(1).max(200).optional() }).default({});
export const subscribeParams = z.object({
  name: eventName, arguments: eventArguments,
  delivery: z.object({ mode: z.literal('webhook'), url: webhookUrl, secret: z.string().refine(value => Boolean(secretBytes(value)), 'secret must be whsec_ + base64 of 24-64 random bytes') }),
  cursor: z.string().nullable().optional(), maxAgeMs: z.number().int().nonnegative().optional(), ttlMs: z.number().int().positive().nullable().optional(),
}).passthrough();
export const unsubscribeParams = z.object({
  name: eventName, arguments: eventArguments, delivery: z.object({ mode: z.literal('webhook').optional(), url: webhookUrl }).passthrough(),
}).passthrough();
const DEFAULT_TTL = 24 * 3600_000;
const MAX_TTL = 7 * 24 * 3600_000;
function subscriptionId(actor: Actor, url: string, name: string, args: Record<string, unknown>) {
  const canonical = JSON.stringify(Object.keys(args).sort().map(key => [key, args[key]]));
  return 'sub_' + createHash('sha256').update([actor.agentClientId, actor.userId, url, name, canonical].join('\n')).digest('hex').slice(0, 40);
}
export class CallbackEndpointError extends Error {
  constructor(public reason: 'challenge_failed' | 'timeout') { super('The webhook did not answer the verification challenge.'); }
}
/** The endpoint must echo a fresh challenge before Amate stores the subscription. */
async function verify(url: string, secret: string, id: string) {
  const challenge = randomBytes(24).toString('base64url');
  const body = JSON.stringify({ type: 'verification', challenge });
  const result = await transport(url, signedHeaders(secret, 'msg_verification_' + randomUUID().replaceAll('-', ''), body, id), body);
  if (result.status === 0) throw new CallbackEndpointError(result.error === 'timeout' ? 'timeout' : 'challenge_failed');
  let echoed = '';
  try { echoed = String((JSON.parse(result.body) as { challenge?: unknown }).challenge ?? ''); } catch { /* not JSON */ }
  const ok = result.status >= 200 && result.status < 300 && echoed.length === challenge.length && timingSafeEqual(Buffer.from(echoed), Buffer.from(challenge));
  if (!ok) throw new CallbackEndpointError('challenge_failed');
}
export async function subscribe(actor: Actor & { allowedWorkspaceIds?: string[] }, params: z.infer<typeof subscribeParams>) {
  if (!actor.agentClientId) throw new AppError('forbidden', 'Solo un agente puede suscribirse a eventos.', 403);
  const args = params.arguments;
  if (args.workspaceId && !actor.allowedWorkspaceIds?.includes(args.workspaceId)) throw new AppError('forbidden', 'No tienes acceso a ese espacio.', 403);
  const id = subscriptionId(actor, params.delivery.url, params.name, args);
  const ttl = params.ttlMs === undefined ? DEFAULT_TTL : Math.min(params.ttlMs ?? MAX_TTL, MAX_TTL);
  const expiresAt = new Date(Date.now() + ttl);
  const [existing] = await getDb().select({ secret: hooks.secret }).from(hooks).where(and(eq(hooks.id, id), gt(hooks.expiresAt, new Date())));
  if (!existing || existing.secret !== params.delivery.secret) {
    if (!existing) await assertRoom(actor.agentClientId, actor.userId);
    await verify(params.delivery.url, params.delivery.secret, id);
  }
  await getDb().insert(hooks).values({
    id, clientId: actor.agentClientId, userId: actor.userId, source: 'mcp', format: 'standard', url: params.delivery.url, secret: params.delivery.secret,
    events: params.name === 'inbox' ? [...agentWebhookEvents] : [params.name], workspaceId: args.workspaceId ?? null,
    eventName: params.name, arguments: args, expiresAt,
  }).onConflictDoUpdate({ target: hooks.id, set: { secret: params.delivery.secret, expiresAt, disabledAt: null } });
  // Ask for a refresh a little before the subscription lapses.
  return { resultType: 'complete', id, refreshBefore: new Date(expiresAt.getTime() - Math.min(ttl / 10, 3600_000)).toISOString(), cursor: null, truncated: false };
}
export async function unsubscribe(actor: Actor, params: z.infer<typeof unsubscribeParams>) {
  if (!actor.agentClientId) throw new AppError('forbidden', 'Solo un agente puede cancelar sus suscripciones.', 403);
  await getDb().delete(hooks).where(and(eq(hooks.id, subscriptionId(actor, params.delivery.url, params.name, params.arguments)),
    eq(hooks.clientId, actor.agentClientId), eq(hooks.userId, actor.userId)));
  return { resultType: 'complete' };
}

/* ───────────────────────── delivery queue ───────────────────────── */

/** Turns new inbox rows of agents into deliveries. Future reminders join once their time arrives. */
async function enqueue() {
  await getDb().execute(sql`insert into agent_webhook_deliveries (id, webhook_id, notification_id)
    select 'evt_' || replace(gen_random_uuid()::text, '-', ''), w.id, n.id
    from notifications n
    join agent_webhooks w on w.client_id = n.client_id and w.user_id = n.user_id
    join documents d on d.id = n.document_id
    where n.recipient_kind = 'agent' and n.kind = any(w.events) and n.read_at is null
      and n.created_at <= now() and n.created_at >= w.created_at and n.created_at > now() - interval '2 days'
      and w.disabled_at is null and (w.expires_at is null or w.expires_at > now())
      and (w.workspace_id is null or w.workspace_id = d.workspace_id)
    on conflict do nothing`);
}
async function claim() {
  return getDb().transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('amate-agent-webhooks'))`);
    const [job] = await tx.select().from(deliveries).where(and(inArray(deliveries.status, ['pending', 'sending']), lte(deliveries.nextAttemptAt, new Date()),
      or(isNull(deliveries.leaseUntil), lte(deliveries.leaseUntil, new Date())))).orderBy(asc(deliveries.nextAttemptAt)).limit(1).for('update');
    if (!job) return;
    const leaseUntil = later(leaseMs);
    await tx.update(deliveries).set({ status: 'sending', leaseUntil }).where(eq(deliveries.id, job.id));
    return { ...job, leaseUntil };
  });
}
type Job = NonNullable<Awaited<ReturnType<typeof claim>>>;
async function settle(job: Job, data: Partial<typeof deliveries.$inferInsert>) {
  await getDb().update(deliveries).set({ leaseUntil: null, ...data }).where(and(eq(deliveries.id, job.id), eq(deliveries.leaseUntil, job.leaseUntil)));
}

const kindText: Record<AgentWebhookEvent, string> = {
  mention: 'te mencionaron', comment_reply: 'respondieron a tu comentario', task_assigned: 'te asignaron una tarea',
  task_reminder: 'llegó un recordatorio', task_completed: 'terminaron una tarea que creaste',
};
async function eventData(notificationId: string) {
  const [row] = await getDb().select({
    id: notifications.id, kind: notifications.kind, documentId: notifications.documentId, commentId: notifications.commentId, taskId: notifications.taskId,
    recipientKey: notifications.recipientKey, workspaceId: documents.workspaceId, title: documents.title, taskTitle: documentTasks.title,
    excerpt: sql<string | null>`left(${documentComments.body}, 280)`, commentAuthor: documentComments.name, commentAuthorKey: documentComments.actorKey,
    originUserId: notifications.originUserId, originClientId: notifications.originClientId,
    originName: sql<string | null>`case when ${notifications.originClientId} is not null then ${agentNameSql(notifications.originClientId, notifications.originUserId)}
      else (select u.name from "user" u where u.id = ${notifications.originUserId}) end`,
  }).from(notifications).innerJoin(documents, eq(documents.id, notifications.documentId))
    .leftJoin(documentComments, eq(documentComments.id, notifications.commentId)).leftJoin(documentTasks, eq(documentTasks.id, notifications.taskId))
    .where(and(eq(notifications.id, notificationId), isNull(notifications.readAt), visibleNotification()));
  if (!row) return null;
  const from = row.commentAuthorKey ? { key: row.commentAuthorKey, name: row.commentAuthor }
    : row.originUserId ? { key: row.originClientId ? `agent:${row.originClientId}:${row.originUserId}` : `user:${row.originUserId}`, name: row.originName } : null;
  const url = new URL(notificationLink({ workspaceId: row.workspaceId, documentId: row.documentId, commentId: row.commentId, taskId: row.taskId }),
    process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').href;
  return {
    notificationId: row.id, kind: row.kind, recipientKey: row.recipientKey, workspaceId: row.workspaceId, documentId: row.documentId, documentTitle: row.title,
    commentId: row.commentId, taskId: row.taskId, taskTitle: row.taskTitle, excerpt: row.excerpt, from, url,
  };
}
type EventData = NonNullable<Awaited<ReturnType<typeof eventData>>>;
/**
 * Text for destinations that start an agent run from free text (Claude scheduled tasks). It carries
 * identifiers and a link, never instructions copied from the comment, which the receiving agent reads itself.
 */
function summaryText(data: EventData) {
  const subject = data.taskTitle ? `la tarea «${data.taskTitle}»` : `la página «${data.documentTitle}»`;
  return [
    `${appName} · ${kindText[data.kind as AgentWebhookEvent] ?? data.kind}${data.from?.name ? ` (${data.from.name})` : ''} en ${subject}.`,
    `notificationId=${data.notificationId} workspaceId=${data.workspaceId} documentId=${data.documentId}` +
      (data.taskId ? ` taskId=${data.taskId}` : '') + (data.commentId ? ` commentId=${data.commentId}` : ''),
    `Abre ${data.url} o usa el MCP de ${appName} (list_notifications, read_task, read_comment).`,
  ].join('\n');
}
type Hook = typeof hooks.$inferSelect;
function send(hook: Hook, eventId: string, name: string, data: object, text: string) {
  if (hook.format === 'claude_routine') {
    const body = JSON.stringify({ text });
    return transport(hook.url, {
      ...signedHeaders(hook.secret, eventId, body), authorization: `Bearer ${hook.token ?? ''}`,
      'anthropic-version': '2023-06-01', 'anthropic-beta': 'experimental-cc-routine-2026-04-01',
    }, body);
  }
  const body = JSON.stringify({ eventId, name, timestamp: new Date().toISOString(), data, cursor: null });
  if (Buffer.byteLength(body) > MAX_BODY) return Promise.resolve<PostResult>({ status: 413, body: '' });
  return transport(hook.url, signedHeaders(hook.secret, eventId, body, hook.source === 'mcp' ? hook.id : undefined), body);
}
async function deliver(job: Job) {
  const [hook] = await getDb().select().from(hooks).where(eq(hooks.id, job.webhookId));
  if (!hook || hook.disabledAt || (hook.expiresAt && hook.expiresAt <= new Date())) { await settle(job, { status: 'cancelled' }); return; }
  const data = await eventData(job.notificationId);
  // Read, deleted, or no longer visible (access or consent revoked): never deliver.
  if (!data) { await settle(job, { status: 'cancelled' }); return; }
  const name = hook.source === 'mcp' && hook.eventName ? hook.eventName : data.kind;
  // A routine fire starts a new session and has no idempotency key: never retry an attempt whose outcome is unknown.
  const once = hook.format === 'claude_routine';
  await getDb().update(deliveries).set({ attempts: job.attempts + 1 }).where(eq(deliveries.id, job.id));
  const result = await send(hook, job.id, name, data, summaryText(data));
  await getDb().update(hooks).set({ lastStatus: describe(result), lastDeliveryAt: new Date() }).where(eq(hooks.id, hook.id));
  if (result.status >= 200 && result.status < 300) { await settle(job, { status: 'sent' }); return; }
  if (result.status === 410) {
    await getDb().update(hooks).set({ disabledAt: new Date() }).where(eq(hooks.id, hook.id));
    await settle(job, { status: 'failed' }); return;
  }
  const retryable = once ? result.status === 429 || (result.status === 0 && ['EBLOCKED', 'ENOTFOUND', 'ECONNREFUSED'].includes(result.error ?? ''))
    : result.status !== 413 && (result.status === 0 || result.status === 408 || result.status === 425 || result.status === 429 || result.status >= 500);
  if (!retryable || job.attempts + 1 >= 6) { await settle(job, { status: 'failed' }); return; }
  await settle(job, { status: 'pending', nextAttemptAt: later(Math.min(30 * 60_000, 30_000 * 2 ** job.attempts)) });
}
/** Bounded work, safe across concurrent requests and restarts, like the email queue. */
export async function dispatchAgentWebhooks() {
  await enqueue();
  let processed = 0;
  const deadline = Date.now() + 20_000;
  while (processed < 10 && Date.now() < deadline) {
    const job = await claim(); if (!job) break;
    try { await deliver(job); }
    catch { await settle(job, { status: 'pending', nextAttemptAt: later(5 * 60_000) }); console.warn('Agent webhook retry scheduled'); }
    processed++;
  }
  return { processed };
}
