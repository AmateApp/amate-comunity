import { timingSafeEqual } from 'node:crypto';
import { and, eq, gt, lt, notExists, sql } from 'drizzle-orm';
import { aiUsage, getDb, scribaTurns } from '@amate/db';
import { processAssetCleanup } from '@/lib/asset-cleanup';
import { pruneScribaFiles } from '@/lib/scriba/files';

export const maxDuration = 180;

export async function GET(request: Request) {
  const token = process.env.CRON_SECRET,
    auth = Buffer.from(request.headers.get('authorization') ?? ''),
    expected = Buffer.from('Bearer ' + token);
  if (!token || auth.length !== expected.length || !timingSafeEqual(auth, expected))
    return new Response(null, { status: 401 });

  if (new URL(request.url).searchParams.has('storage')) {
    const { syncStorage } = await import('@/lib/cloud-sync');
    const status = await syncStorage();
    return Response.json(status, { status: status.failed ? 503 : 200 });
  }
  const db = getDb();
  const cutoff = sql`now() - interval '15 minutes'`;
  const recentTurn = db.select({ id: scribaTurns.id }).from(scribaTurns).where(and(
    eq(scribaTurns.id, aiUsage.id),
    eq(scribaTurns.state, 'working'),
    gt(sql`coalesce(${scribaTurns.lastStepAt}, ${scribaTurns.createdAt})`, cutoff),
  ));
  await db
    .update(aiUsage)
    .set({ state: 'failed', reservedMicros: 0 })
    .where(and(eq(aiUsage.state, 'working'), lt(aiUsage.createdAt, cutoff), notExists(recentTurn)));
  const [files, media] = await Promise.allSettled([ pruneScribaFiles(), processAssetCleanup()]);
  if (files.status === 'rejected') throw files.reason;
  if (media.status === 'rejected') throw media.reason;
  return Response.json({ removedAttachments: files.value, mediaCleanup: media.value },
    { status: media.value.failed ? 503 : 200 });
}
