import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { getDb, scribaTurns as turns } from '@amate/db';
import { z } from 'zod';
import { AppError } from '../errors';
import { access, documentAccess, type Actor } from '../service';
import type { InterfaceCommand } from './interface-protocol';
import type { Identity } from './preferences';

type BrowserCommand = { type: 'ollama'; body: string } | { type: 'interface'; command: InterfaceCommand };
export type BrowserTransport = { send: (request: BrowserCommand & { step: string }) => void; signal: AbortSignal };
const replySchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), body: z.string().min(1).max(500000) }),
  z.strictObject({ ok: z.literal(false), reason: z.literal('vision').optional() }),
]);
const expired = () => new AppError('scriba_expired', 'La consulta de Ambar venció.', 409);
const stepIdentity = z.object({ step: z.uuid(), requestId: z.uuid() });
const localMessage = z.union([
  stepIdentity.extend({ reply: replySchema }).strict(),
  stepIdentity.extend({ chunk: z.string().min(1).max(500000), offset: z.int().min(0).max(4_000_000) }).strict(),
  stepIdentity.extend({ reply: z.strictObject({ ok: z.literal(true), streamed: z.literal(true) }) }).strict(),
]);

export async function deliverLocalReply(actor: Actor, workspaceId: string, raw: unknown) {
  await access(actor, workspaceId);
  const message = localMessage.parse(raw);
  const { step, requestId } = message;
  const receiving = sql`left(${turns.localReply}, 1) = '+'`;
  const buffer = sql`substring(coalesce(${turns.localReply}, '') from 2)`;
  const owned = and(
    eq(turns.workspaceId, workspaceId), eq(turns.userId, actor.userId), eq(turns.requestId, requestId),
    eq(turns.localStep, step), eq(turns.state, 'working'), or(isNull(turns.localReply), receiving),
  );
  // The same one-use mailbox works across replicas. '+' is an unfinished SSE body, '=' is sealed.
  let value: SQL | string;
  let guard: SQL | undefined;
  if ('chunk' in message) {
    if (message.offset + Buffer.byteLength(message.chunk) > 4_000_000) throw expired();
    value = sql`'+' || ${buffer} || ${message.chunk}`;
    guard = sql`octet_length(${buffer}) = ${message.offset}`;
  } else if ('streamed' in message.reply) {
    value = sql`'=' || ${buffer}`;
    guard = receiving;
  } else {
    value = JSON.stringify(message.reply);
  }
  const db = getDb();
  const [turn] = await db.select({ target: sql<string | null>`${turns.highlightEvidence}->>'documentId'` }).from(turns).where(owned);
  if (turn?.target) await documentAccess({ ...actor, allowedWorkspaceIds: [workspaceId] }, turn.target, 'reader');
  const [accepted] = await db.update(turns).set({ localReply: value }).where(and(owned, guard)).returning({ id: turns.id });
  if (!accepted && 'chunk' in message) {
    // Retrying an acknowledged offset is harmless only if it contains the same UTF-8 bytes.
    const [duplicate] = await db.select({ id: turns.id }).from(turns).where(and(owned, receiving,
      sql`substring(convert_to(${buffer}, 'UTF8') from ${message.offset + 1}::int for ${Buffer.byteLength(message.chunk)}::int) = convert_to(${message.chunk}, 'UTF8')`));
    if (duplicate) return { ok: true };
  }
  if (!accepted) throw expired();
  return { ok: true };
}

// The initiating stream carries the command. Its one-use reply may arrive on another replica.
export function browserSteps(id: Identity, turnId: string, transport: BrowserTransport) {
  const db = getDb();
  const owned = and(eq(turns.id, turnId), eq(turns.workspaceId, id.workspaceId), eq(turns.userId, id.userId), eq(turns.state, 'working'));
  let pending = Promise.resolve();
  return (command: BrowserCommand, signal: AbortSignal, onChunk?: (chunk: string) => void) => {
    const active = AbortSignal.any([signal, transport.signal]);
    const result = pending.then(async () => {
      active.throwIfAborted();
      await access(id, id.workspaceId);
      const step = randomUUID();
      const [started] = await db.update(turns).set({ localStep: step, localReply: null })
        .where(and(owned, isNull(turns.localStep))).returning({ id: turns.id });
      if (!started) throw expired();
      const matching = and(owned, eq(turns.localStep, step));
      try {
        active.throwIfAborted();
        transport.send({ ...command, step });
        let consumed = 0;
        for (;;) {
          await delay(onChunk ? 150 : 500, undefined, { signal: active });
          const reply = onChunk ? sql<string | null>`case when left(${turns.localReply}, 1) in ('+', '=')
            then left(${turns.localReply}, 1) || substring(${turns.localReply} from ${consumed + 2}::int)
            else ${turns.localReply} end` : turns.localReply;
          const [row] = await db.select({ reply }).from(turns).where(matching);
          if (!row) throw expired();
          if (row.reply === null) continue;
          if (row.reply.startsWith('+') || row.reply.startsWith('=')) {
            if (!onChunk) throw expired();
            const next = row.reply.slice(1);
            if (next) { onChunk(next); consumed += Array.from(next).length; }
            if (row.reply.startsWith('=')) return { ok: true as const, body: '' };
          } else return replySchema.parse(JSON.parse(row.reply));
        }
      } finally {
        await db.update(turns).set({ localStep: null, localReply: null }).where(matching);
      }
    });
    pending = result.then(() => {}, () => {});
    return result;
  };
}
export type BrowserSteps = ReturnType<typeof browserSteps>;
