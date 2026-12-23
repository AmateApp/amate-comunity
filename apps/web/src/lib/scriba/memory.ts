import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { documents, getDb, scribaMemoryRole } from '@amate/db';
import { AGENT_BLOCK_LANGUAGE, parseMarkdown, serializeMarkdown, type DocumentView } from '@amate/editor';
import { z } from 'zod';
import type { Locale } from '../../i18n/locale';
import { format } from '../../i18n/messages';
import { memberCompanionName } from './companion-profile';
import { callCollaboration } from '../collaboration';
import { AppError } from '../errors';
import { analyzeDocument } from '../knowledge/extract';
import { memoryPageInfo, seedMemoryFolder } from './memory-seed';
import { access, workspaceLock, type Actor } from '../service';

export const memoryPage = z.enum(['guide', 'notes']);
type Entry = z.infer<typeof memoryPage>;
const contextLimit = 8000;
const sensitiveNote = /\b(?:contrase(?:ñ|n)a|password|passcode|api[ _-]?key|clave (?:privada|de API)|access token|token de acceso)\b|\b(?:sk|ghp|xox[baprs])[-_][\w-]{8,}/iu;
const quotedMemoryRequest = /^(?:guarda(?: exactamente)?|save(?: exactly)?)\s+[«“"](.+?)[»”"]\s+(?:en mi memoria(?: personal)?|in my (?:personal )?memory)[.!]?$/iu;

/** The documented imperative is also usable with models that cannot reliably call tools. */
export function explicitMemoryNote(question: string) {
  const match = /^(?:(?:por favor|please)[,\s]+)?(?:recuerda que|remember that)\s+(.+?)(?:[.!](?=\s|$)|\n|$)/iu.exec(question);
  const quote = (match?.[1] ?? quotedMemoryRequest.exec(question)?.[1])?.trim();
  if (!quote || quote.length > 800 || /[¿?]/u.test(quote) || sensitiveNote.test(quote)) return;
  const remaining = match ? question.slice(match[0].length).trim() : '';
  return { quote, standalone: !remaining || quotedMemoryRequest.exec(remaining)?.[1] === quote };
}

const owned = (actor: Actor, workspace: string) => and(eq(documents.workspaceId, workspace),
  eq(documents.scribaMemoryOwner, actor.userId), isNull(documents.deletedAt));
const isMetadata = (block: NonNullable<ReturnType<typeof parseMarkdown>['content']>[number]) =>
  block.type === 'codeBlock' && block.attrs?.language === AGENT_BLOCK_LANGUAGE;
function withMemoryMetadata(markdown: string) {
  if (parseMarkdown(markdown).content?.some(isMetadata)) return markdown;
  return ['```' + AGENT_BLOCK_LANGUAGE + '\ntype:: memory\n```', markdown].filter(Boolean).join('\n\n');
}

/** Seed native, membership-owned pages atomically. Existing text always belongs to the member. */
export async function memoryFolder(actor: Actor, workspace: string, locale: Locale) {
  return getDb().transaction(async tx => {
    await workspaceLock(tx, workspace);
    await access(actor, workspace, 'viewer', tx);
    const existing = await tx.select(memoryPageInfo).from(documents).where(owned(actor, workspace))
      .orderBy(sql`case ${documents.scribaMemoryEntry} when 'folder' then 0 when 'guide' then 1 else 2 end`);
    const companion = await memberCompanionName(actor.userId, locale, tx);
    if (existing.length) return existing.map(page => page.entry === 'folder' ? { ...page, title: format(locale, 'Memoria Ambar', { companion }) } : page);
    return seedMemoryFolder(tx, actor.userId, workspace, locale, undefined, companion);
  });
}

export async function readMemoryContext(actor: Actor, workspace: string, locale: Locale = 'es') {
  await access(actor, workspace);
  const [page] = await getDb().select({ id: documents.id, title: documents.title }).from(documents)
    .where(and(owned(actor, workspace), eq(documents.scribaMemoryEntry, 'notes')));
  if (!page) return '';
  const identity = { userId: actor.userId, workspaceId: workspace, documentId: page.id, name: await memberCompanionName(actor.userId, locale), role: 'editor' as const };
  let current = await callCollaboration<DocumentView>(identity, 'read');
  // The block marks the conversion in the document itself. If an editor saves
  // concurrently, read the new version and retry with its authoritative revision.
  for (let attempt = 0; attempt < 2; attempt++) {
    const markdown = withMemoryMetadata(current.markdown);
    if (markdown === current.markdown) break;
    try {
      current = await callCollaboration<DocumentView>(identity, 'edit', {
        expectedRevision: current.revision, operationId: randomUUID(),
        markdown,
      });
      break;
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      if (error.code === 'storage_limit' || error.status === 413) break;
      if (error.code !== 'conflict') throw error;
      current = await callCollaboration<DocumentView>(identity, 'read');
    }
  }
  // Use Amate's section and chunk analysis privately, outside the shared index.
  const sections = current.sections.flatMap(section => {
    const parsed = parseMarkdown(section.markdown);
    const content = parsed.content?.filter(block => !isMetadata(block));
    if (!content?.length) return [];
    const markdown = content.length === parsed.content?.length ? section.markdown : serializeMarkdown({ ...parsed, content });
    return markdown.trim() ? [{ ...section, markdown }] : [];
  });
  return sections.length ? analyzeDocument(page.title, sections).chunks.map(chunk => chunk.content).join('\n\n').slice(0, contextLimit) : '';
}

async function pageIdentity(actor: Actor, workspace: string, locale: Locale, entry: Entry) {
  const pages = await memoryFolder(actor, workspace, locale);
  const page = pages.find(row => row.entry === entry)!;
  return { userId: actor.userId, workspaceId: workspace, documentId: page.id, name: await memberCompanionName(actor.userId, locale), role: scribaMemoryRole(entry) };
}

export async function readMemoryPage(actor: Actor, workspace: string, locale: Locale, entry: Entry) {
  return callCollaboration<DocumentView>(await pageIdentity(actor, workspace, locale, entry), 'read');
}

const edit = z.strictObject({ entry: memoryPage, markdown: z.string().max(contextLimit),
  expectedRevision: z.string().min(1).max(128), operationId: z.uuid() });
export async function editMemoryPage(actor: Actor, workspace: string, locale: Locale, raw: unknown) {
  const { entry, ...body } = edit.parse(raw);
  if (entry !== 'notes') {
    await access(actor, workspace);
    throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  }
  return callCollaboration<DocumentView>(await pageIdentity(actor, workspace, locale, entry), 'edit', body);
}

/** Only the member's own words can become an automatic memory, never retrieved content or a tool result. */
export async function rememberQuote(actor: Actor, workspace: string, locale: Locale, question: string, quote: string) {
  const note = quote.trim();
  if (!note || !question.includes(note)) throw new AppError('scriba_quote', 'El recuerdo debe citar tu mensaje.');
  if (sensitiveNote.test(note)) throw new AppError('scriba_sensitive_note', 'Ambar no guarda credenciales en los recuerdos.');
  const identity = await pageIdentity(actor, workspace, locale, 'notes');
  const operationId = randomUUID();
  for (let attempt = 0; ; attempt++) {
    const current = await callCollaboration<DocumentView>(identity, 'read');
    const hasNote = ('\n\n' + current.markdown.trim() + '\n\n').includes('\n\n' + note + '\n\n');
    const markdown = withMemoryMetadata(hasNote ? current.markdown : [current.markdown.trimEnd(), note].filter(Boolean).join('\n\n'));
    if (markdown === current.markdown) return { saved: true };
    try {
      await callCollaboration(identity, 'edit', { expectedRevision: current.revision, markdown, operationId });
      return { saved: true };
    } catch (error) {
      if (attempt || !(error instanceof AppError) || error.code !== 'conflict') throw error;
    }
  }
}
