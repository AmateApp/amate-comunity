import { sql, type SQLWrapper } from 'drizzle-orm';
import { type WorkspaceBranding } from '@amate/db';

// Extension boundary. Compiled into the server, never toggled by a request.
export const workspaceBrandingInstalled = false;
export function brandEntitlement(_workspace: string | SQLWrapper) {
  return sql<boolean>`${workspaceBrandingInstalled}::boolean`;
}
export function effectiveBranding() {
  return sql<WorkspaceBranding | null>`null::jsonb`;
}
