import { destinations, visitorSite, visitorFilter, copiedTitle, copiedLabel, copiedMarkdown } from './site-access';
import { communityReleases as copies } from '@amate/db';
import { and, eq, sql } from 'drizzle-orm';
import { getDb, documents } from '@amate/db';
import { cache } from 'react';
import { appLink } from '../app-url';
import type { Reader } from '../usage/resources';
export type Publication = 'inherit' | 'public' | 'private';
export const documentUrl = (w: string, id: string) =>
  appLink(`/help/${encodeURIComponent(w)}/docs/${encodeURIComponent(id)}`);
export const hubUrl = (w: string) => appLink(`/help/${encodeURIComponent(w)}`);
export const published = (w: string) =>
  sql`${documents.id} in (select r.document_id from community_releases r join community_sites s on s.id = r.site_id
    where s.workspace_id = ${w} and s.enabled and not r.hidden and s.target in (${sql.join(destinations(w).map(t => sql`${t.key}`), sql`,`)}))`;
export const publicHelpCenter = cache(async (w: string) => {
    const result = await visitorSite(w);
    if (!result || result.locked) return;
    return { name: result.site.name, branding: null };
});
export async function publicNodes(w: string, db: Reader = getDb()) {
    const gate = await visitorFilter(w);
    if (!gate) return [];
    return db.select({ id: documents.id, title: copiedTitle, parentId: documents.parentId, kind: documents.kind, navigationLabel: copiedLabel })
      .from(documents).innerJoin(copies, eq(copies.documentId, documents.id)).where(gate.condition).orderBy(copiedTitle, documents.id);
}
export async function publicDocument(w: string, id: string) {
    const gate = await visitorFilter(w);
    if (!gate) return;
    const [doc] = await getDb().select({ id: documents.id, title: copiedTitle, kind: documents.kind, navigationLabel: copiedLabel,
      mediaOrigins: documents.mediaOrigins, markdown: copiedMarkdown, releaseVersion: sql<number | null>`nullif(${copies.version}, 0)` })
      .from(documents).innerJoin(copies, eq(copies.documentId, documents.id)).where(and(gate.condition, eq(documents.id, id)));
    return doc;
}
