import { sql, type SQLWrapper } from 'drizzle-orm';
import { type WorkspaceBranding } from '@amate/db';

// Extension boundary. Compiled into the server, never toggled by a request.
export function brandEntitlement(_workspace: string | SQLWrapper) {
  return sql<boolean>`false`;
}
export function effectiveBranding() {
  return sql<WorkspaceBranding | null>`null::jsonb`;
}
