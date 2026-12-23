import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { databaseConnection } from './connection';
import * as schema from './schema';
export * from './schema';
export * from './highlights';
export { taskPriorities, taskStatuses } from './task-statuses';
export { agentWebhookEvents, notificationKinds, type NotificationKind } from './notification-kinds';
export * from './knowledge-text';
export * from './agent-identity';
export * from './block-attribution';
export * from './sharing';
export * from './skills';
export * from './workspace-locks';
export * from './scriba-approval';
export * from './snapshot-retention';
export { schema };
export { databaseConnection, sessionDatabaseUrl } from './connection';
let db: ReturnType<typeof drizzle<typeof schema>> | undefined;
let pool: Pool | undefined;
export function getDb() {
  if (!db) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ ...databaseConnection(process.env.DATABASE_URL), max: 5, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000 });
    db = drizzle(pool, { schema });
  }
  return db;
}
export function getPool() { getDb(); return pool!; }
export async function closeDb() { await pool?.end(); pool = undefined; db = undefined; }
export type Database = ReturnType<typeof getDb>;
