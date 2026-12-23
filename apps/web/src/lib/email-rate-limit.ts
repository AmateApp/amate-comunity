import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getDb, rateLimit } from '@amate/db';
import { AppError } from './errors';

// Atomic database counters also apply across Vercel instances. Keys contain no email/IP.
export async function limitEmailRequests(scope: string, identity: string, max: number, windowSeconds = 900) {
  const key = `mail:${scope}:${createHash('sha256').update(identity).digest('hex')}`;
  const now = Date.now();
  const cutoff = now - windowSeconds * 1000;
  const [counter] = await getDb().insert(rateLimit).values({ id: randomUUID(), key, count: 1, lastRequest: now })
    .onConflictDoUpdate({ target: rateLimit.key, set: {
      count: sql`case when ${rateLimit.lastRequest} <= ${cutoff} then 1 else ${rateLimit.count} + 1 end`,
      lastRequest: sql`case when ${rateLimit.lastRequest} <= ${cutoff} then ${now} else ${rateLimit.lastRequest} end`,
    } }).returning({ count: rateLimit.count });
  if (counter.count > max) throw new AppError('rate_limit', 'Has realizado demasiados intentos. Espera unos minutos e intenta de nuevo.', 429);
}

export async function limitEmailAddress(scope: string, email: string) {
  return limitEmailRequests(`address:${scope}`, email.trim().toLowerCase(), 3);
}
