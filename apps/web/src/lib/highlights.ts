import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { companionProfiles, documentHighlights as marks, documents, getDb, type Database, type HighlightEvidence, type HighlightReceipt, type HighlightReference } from '@amate/db';
import { readDocument, highlightMutation, highlightPage } from '@amate/editor';
import type { Locale } from '@/i18n/locale';
import { pagePath } from './workspace-links';
import { loadStoredDocument } from './stored-document';
import { callCollaboration } from './collaboration';
import { currentAgentGrant, findMentionTargets } from './document-participants';
import { AppError, conflict } from './errors';
import { documentAccess, type Actor } from './service';
import { displayCompanionName } from './scriba/companion-name';
import { memberCompanionName } from './scriba/companion-profile';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Page = z.infer<typeof highlightPage>;

export async function writeHighlight(actor: Actor, documentId: string, raw: unknown) {
  const input = highlightMutation.parse(raw);
  const { identity, document } = await documentAccess(actor, documentId, 'editor');
  if (document.kind !== 'page') throw new AppError('invalid_kind', 'Selecciona una página.');
  const companion = actor.companionHighlights && !actor.agentClientId;
  return callCollaboration<HighlightReceipt>(companion
    ? { ...identity, name: await memberCompanionName(actor.userId, 'es'), companionHighlight: true }
    : identity, 'highlights', input);
}

export async function highlightDirectory(actor: Actor, documentId: string, query: string, locale: Locale) {
  const { document } = await documentAccess(actor, documentId, 'reader');
  if (document.scribaMemoryOwner || document.kind !== 'page') return [];
  const people = await findMentionTargets(getDb(), document, query.slice(0, 100));
  const name = await memberCompanionName(actor.userId, locale);
  return [...people, ...(name.toLowerCase().includes(query.toLowerCase()) ? [{
    key: 'companion:' + actor.userId, name, userId: actor.userId, kind: 'agent' as const, clientId: null, image: null,
  }] : [])];
}

// The page row is updated in the same transaction as any change to the set.
// A shared lock pins both revisions and the quotes for the entire read (also
// when taking a chat snapshot). No calls to collab under a workspace lock.
async function page(tx: Tx, actor: Actor, documentId: string, options: Page, locale: Locale, browser = false) {
  const { document } = await documentAccess(actor, documentId, 'reader', tx);
  if (document.kind !== 'page') throw new AppError('invalid_kind', 'Selecciona una página.');
  const [stamp] = await tx.select({ contentRevision: documents.contentRevision, annotationsRevision: documents.annotationsRevision })
    .from(documents).where(and(eq(documents.id, documentId), isNull(documents.deletedAt),
      actor.agentClientId ? currentAgentGrant(actor.agentClientId, actor.userId, document.workspaceId) : undefined)).for('share');
  if (!stamp) throw new AppError('forbidden', 'No tienes acceso a los subrayados.', 403);
  const { offset = 0, limit = 25, authorKeys, sectionIds, expectedAnnotationsRevision, expectedContentRevision } = options;
  let contentRevision = stamp.contentRevision;
  if (!contentRevision) {
    // Legacy rows may predate the content hash. Never echo a caller's revision.
    const doc = await loadStoredDocument(tx, documentId);
    try { contentRevision = doc ? readDocument(doc).revision : ''; }
    finally { doc?.destroy(); }
  }
  if (expectedAnnotationsRevision !== undefined && expectedAnnotationsRevision !== stamp.annotationsRevision ||
      expectedContentRevision !== undefined && expectedContentRevision !== contentRevision ||
      offset && (expectedAnnotationsRevision === undefined || expectedContentRevision === undefined)) conflict();
  const rows = await tx.select({ mark: marks, companionName: companionProfiles.name })
    .from(marks).leftJoin(companionProfiles, eq(companionProfiles.userId, sql`${marks.author}->>'userId'`))
    .where(and(eq(marks.documentId, documentId), eq(marks.workspaceId, document.workspaceId), isNull(marks.deletedAt),
      authorKeys && inArray(sql`${marks.author}->>'key'`, authorKeys),
      sectionIds && sql`exists (select 1 from jsonb_array_elements(${marks.segments}) s where ${inArray(sql`s->>'sectionId'`, sectionIds)})`))
    .orderBy(asc(marks.createdAt), asc(marks.id)).offset(offset).limit(limit + 1);
  const items = rows.slice(0, limit).map(({ mark, companionName }) => {
    const { author, annotationRevision, color, createdAt, updatedAt } = mark;
    const segments = mark.segments.filter(s => !sectionIds || sectionIds.includes(s.sectionId)).map(s => ({
      blockId: s.blockId, sectionId: s.sectionId, status: s.status, text: s.status === 'resolved' ? s.exact : null,
      weight: s.status === 'resolved' && authorKeys?.includes(author.key) ? 2 : 1,
      ...(browser && s.status === 'resolved' && { start: s.start, end: s.end }),
    }));
    return { highlightId: mark.id, annotationRevision, color, createdAt, updatedAt, segments,
      author: { ...author, name: author.source === 'companion' ? displayCompanionName(companionName, locale) : author.name,
        image: browser ? author.image : null } };
  });
  // Keep the next page recoverable even on small-context adapters. Never
  // split an annotation across two pages or silently skip the overflow.
  if (!browser) {
    let size = 0;
    const end = items.findIndex((item, i) => {
      size += JSON.stringify(item).length;
      return i > 0 && size > 18000;
    });
    if (end > 0) items.splice(end);
  }
  const nextOffset = rows.length > items.length ? offset + items.length : null;
  const annotationsRevision = stamp.annotationsRevision;
  const continuation = nextOffset === null ? null : {
    documentId, authorKeys, sectionIds, offset: nextOffset, expectedAnnotationsRevision: annotationsRevision, expectedContentRevision: contentRevision,
  };
  return { documentId, contentRevision, annotationsRevision, items, nextOffset, partial: nextOffset !== null, baseWeight: 1, continuation };
}

export function listHighlights(actor: Actor, documentId: string, input: Page = {}, browser?: Locale) {
  const options = highlightPage.parse(input);
  return getDb().transaction(tx => page(tx, actor, documentId, options, browser ?? 'es', !!browser));
}
export type HighlightPage = Awaited<ReturnType<typeof listHighlights>>;

export async function captureHighlights(tx: Tx, actor: Actor, workspace: string, reference: HighlightReference, locale: Locale): Promise<HighlightEvidence> {
  const member = { ...actor, allowedWorkspaceIds: [workspace] };
  const { document } = await documentAccess(member, reference.documentId, 'reader', tx);
  const evidence: HighlightEvidence = { ...reference, title: document.title, link: pagePath(workspace, reference.documentId), baseWeight: 1, contentRevision: '', annotationsRevision: 0, quotes: [], partial: false, nextOffset: null };
  let budget = 12000;
  let offset = 0;
  for (;;) {
    const result = await page(tx, member, reference.documentId, { authorKeys: reference.authorKeys, limit: Math.min(20, 200 - offset), offset,
      ...(offset && { expectedContentRevision: evidence.contentRevision, expectedAnnotationsRevision: evidence.annotationsRevision }) }, locale);
    evidence.contentRevision = result.contentRevision;
    evidence.annotationsRevision = result.annotationsRevision;
    for (const { author: { image: _image, ...author }, segments, color, highlightId, annotationRevision } of result.items) {
      for (const { blockId, sectionId, text } of segments) {
        if (!text) continue;
        const quote = { author, highlightId, annotationRevision, blockId, sectionId, color, text, weight: 2 as const };
        const size = JSON.stringify(quote).length;
        if (size > budget) {
          const room = budget - (size - text.length);
          if (room > 0) evidence.quotes.push({ ...quote, text: text.slice(0, room).replace(/[\uD800-\uDBFF]$/, ''), truncated: true });
          return { ...evidence, partial: true, nextOffset: offset };
        }
        evidence.quotes.push(quote);
        budget -= size;
      }
      offset++;
    }
    if (result.nextOffset === null) return evidence;
    if (offset >= 200) return { ...evidence, partial: true, nextOffset: offset };
  }
}
