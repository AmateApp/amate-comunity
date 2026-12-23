import { sql } from 'drizzle-orm';
import type { Database } from './index';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const treeKey = (workspaceId: string) => sql`hashtextextended(${workspaceId}, 0)`;

export async function workspaceLock(tx: Tx, workspaceId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(${treeKey(workspaceId)})`);
}

export async function tryWorkspaceLock(tx: Tx, workspaceId: string) {
  const { rows: [lock] } = await tx.execute<{ acquired: boolean }>(sql`select pg_try_advisory_xact_lock(${treeKey(workspaceId)}) as acquired`);
  return lock.acquired;
}

/** Separate from the tree lock: trash can request a collab snapshot while holding the tree lock. */
export async function lockWorkspaceMedia(tx: Tx, workspaceId: string, exclusive = false) {
  const key = sql`hashtextextended(${workspaceId}, 1)`;
  await tx.execute(exclusive ? sql`select pg_advisory_xact_lock(${key})` : sql`select pg_advisory_xact_lock_shared(${key})`);
}
