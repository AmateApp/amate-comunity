import {
  pgTable,
  text,
  integer,
  timestamp,
  bigint,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { workspaces } from './schema';

const bytes = (name: string) => bigint(name, { mode: 'number' });
const time = (name: string) => timestamp(name, { withTimezone: true });
const workspace = () =>
  text('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' });

// Optional per-workspace storage caps set by the operator.
export const workspaceLimits = pgTable('workspace_limits', {
  workspaceId: workspace().primaryKey(),
  storageBytes: bytes('storage_bytes').notNull(),
}, t => [check('workspace_storage_positive', sql`${t.storageBytes} > 0`)]);

export const supportStorage = pgTable('support_storage', {
  workspaceId: workspace().primaryKey(),
  usedBytes: bytes('used_bytes').notNull().default(0),
});
/** Monetary usage is retained independently of private Amber transcripts. */
export const aiUsage = pgTable('ai_usage', {
  id: text('id').primaryKey(),
  workspaceId: workspace(),
  state: text('state').notNull().default('working'),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  reservedMicros: bytes('reserved_micros').notNull().default(0),
  chargeMicros: bytes('charge_micros').notNull().default(0),
  generationId: text('generation_id'),
  createdAt: time('created_at').notNull().defaultNow(),
}, t => [
  index('ai_usage_workspace_idx').on(t.workspaceId, t.createdAt),
  index('ai_usage_created_idx').on(t.createdAt),
]);
