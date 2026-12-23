import { sql } from 'drizzle-orm';
import { parseMarkdown } from '@amate/editor';
import type { Database } from '@amate/db';
import { documentMedia } from './document-media';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Source = {
  id: string;
  origins: Record<string, string> | null;
  markdown: string | null;
  content: ReturnType<typeof parseMarkdown> | null;
};

/** Caller holds both the tree lock (templates, publications, trash) and the media writer lock. */
export async function retainedDocumentMedia(tx: Tx, workspaceId: string, origin: string, names: string[]) {
  const sought = new Set(names);
  const retained = new Set<string>();
  // Voice Markdown contains the asset UUID without its storage extension.
  const patterns = sql.param(names.map(name => '%' + name.split('.')[0] + '%'));
  const live = sql`workspace_id = ${workspaceId} and kind = 'page' and purged_at is null
    and (deleted_at is null or deleted_at > now() - interval '30 days')`;
  const aliases = await tx.execute<{ id: string; file: string }>(sql`
    select d.id, m.key as file from documents d cross join lateral jsonb_each_text(d.media_origins) m
    where ${live} and m.value = ${origin} and m.key = any(${sql.param(names)}::text[])`);
  const addresses = new Set(aliases.rows.map(row => row.id + '/' + row.file));

  // The persistence writer stores the current Markdown with the Yjs update.
  // Restore uses snapshot.markdown. Only decode candidates, in bounded chunks,
  // so a literal filename in code or prose isn't treated as a media reference.
  await tx.execute(sql`declare media_sources no scroll cursor for
    with pages as not materialized (select id, media_origins, search_text from documents where ${live})
    select id, media_origins as origins, search_text as markdown, null::jsonb as content
      from pages where search_text like any(${patterns}::text[])
    union all select p.id, p.media_origins, s.markdown, null from pages p
      join document_snapshots s on s.document_id = p.id where s.markdown like any(${patterns}::text[])
    union all select p.id, p.media_origins, r.markdown, null from pages p
      join document_public_releases r on r.document_id = p.id where r.markdown like any(${patterns}::text[])
    union all select n->>'id', n->'mediaOrigins', null, n->'content' from workspace_templates t
      cross join lateral jsonb_array_elements(t.snapshot->'nodes') n
      where t.workspace_id = ${workspaceId} and (n->'content')::text like any(${patterns}::text[])`);
  while (retained.size < sought.size) {
    const { rows } = await tx.execute<Source>(sql`fetch forward 8 from media_sources`);
    for (const source of rows) {
      const content = source.content ?? parseMarkdown(source.markdown!);
      for (const ref of documentMedia(content)) {
        if (!sought.has(ref.file)) continue;
        // Templates freeze the logical node's origin map even if the node itself is later purged.
        const owner = ref.documentId === source.id ? source.origins?.[ref.file] ?? source.id : ref.documentId;
        if (owner === origin || (ref.documentId !== source.id && addresses.has(ref.documentId + '/' + ref.file))) retained.add(ref.file);
      }
    }
    if (rows.length < 8) break;
  }
  await tx.execute(sql`close media_sources`);
  return retained;
}
