import { eq, sql } from 'drizzle-orm';
import { documents, getDb, workspaces, type Database } from '@amate/db';
import { civilDay, defaultFormats, getDocumentBlocks, jsonDocument, readDocument, sectionRanges, workspaceFormats } from '@amate/editor';
import { z } from 'zod';
import { documentAccess, type Actor } from '../service';
import { loadStoredDocument } from '../stored-document';
import { AppError, conflict } from '../errors';
import { invalid } from './calendar';

export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
export const blockId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
export const unavailable = () => new AppError('not_found', 'No se encontró el documento.', 404);

export async function temporalPage(actor: Actor, id: string, role: 'reader' | 'editor', db: Tx | Database = getDb()) {
  const { document } = await documentAccess(actor, id, role, db);
  if (document.kind !== 'page' || document.skillFormat || document.scribaMemoryOwner || document.purgedAt) throw unavailable();
  return document;
}

export async function workspaceZone(tx: Tx, workspaceId: string) {
  const [space] = await tx.select({ formats: workspaces.formats }).from(workspaces).where(eq(workspaces.id, workspaceId));
  if (!space) throw unavailable();
  const zone = workspaceFormats.shape.timeZone.safeParse((space.formats ?? defaultFormats).timeZone);
  if (!zone.success || /^[+-]/.test(zone.data)) throw invalid();
  return zone.data;
}

// Writers hold the document row FOR UPDATE (collab's update and snapshot
// locks both conflict). Read-only callers use a repeatable-read snapshot.
export async function durableSource(tx: Tx, documentId: string) {
  const doc = await loadStoredDocument(tx, documentId);
  if (!doc) throw new AppError('missing_source', 'Espera a que se guarde el documento e inténtalo de nuevo.', 409);
  try {
    const json = jsonDocument(doc);
    const sections = sectionRanges(doc, json);
    const blocks = getDocumentBlocks(doc);
    let section = 0;
    const paragraphs = blocks.flatMap(block => {
      const node = json.content?.[block.index];
      if (!node || node.type !== 'paragraph' || !block.id) return [];
      // Avoid joining text across an invisible or non-text inline node.
      if (node.content?.some(child => child.type !== 'text' && child.type !== 'hardBreak')) return [];
      const text = node.content?.map(child => child.text ?? '\n').join('') ?? '';
      if (!text.trim()) return [];
      while (sections[section]?.end <= block.index) section++;
      return [{ blockId: block.id, blockHash: block.hash, sectionId: sections[section]?.id ?? null, text }];
    });
    return { revision: readDocument(doc).revision, paragraphs, blocks };
  } finally { doc.destroy(); }
}

const selection = z.strictObject({ blockId: blockId.optional(), offset: z.coerce.number().int().min(0).max(2 ** 21).default(0) });
export async function sourceOptions(actor: Actor, id: string, raw: unknown) {
  const parsed = selection.safeParse(raw);
  if (!parsed.success) throw invalid();
  const input = parsed.data;
  return getDb().transaction(async tx => {
    const page = await temporalPage(actor, id, 'editor', tx);
    const timeZone = await workspaceZone(tx, page.workspaceId);
    const { paragraphs, revision } = await durableSource(tx, id);
    const matches = input.blockId ? paragraphs.filter(row => row.blockId === input.blockId) : paragraphs;
    if (input.blockId && matches.length !== 1) conflict('El párrafo cambió. Revisa la fuente guardada.');
    // List previews stay small. Fetch one full paragraph for precise selection.
    const pageItems = matches.slice(input.offset, input.offset + 30);
    return { revision, timeZone, today: civilDay(new Date(), timeZone),
      paragraphs: input.blockId ? pageItems : pageItems.map(item => ({ ...item, text: item.text.slice(0, 140) })),
      nextOffset: input.offset + pageItems.length < matches.length ? input.offset + pageItems.length : null };
  }, { isolationLevel: 'repeatable read' });
}

export async function lockSource(tx: Tx, id: string, operationId: string) {
  // The same actor can submit a reused operation id to two different workspaces.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${operationId}, 2))`);
  await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, id)).for('update');
}
