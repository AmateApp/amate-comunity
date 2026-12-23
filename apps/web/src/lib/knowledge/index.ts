import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { getDb, documents, documentHighlights, knowledgeChunks, knowledgeDocuments, knowledgeEdges, knowledgeSearchVector, workspaces } from '@amate/db';
import { hasRole, strongerRole, type Role } from '@amate/db/roles';
import { listHighlights } from '../highlights';
import { AppError } from '../errors';
import { documentsNamedIn } from '../document-references';
import { documentAccess, reachableNodes, service, workspaceScope, type Actor } from '../service';
import { dequantize, embedSafely, quantize, similarity } from './embeddings';
import { foldText, normalizeKey } from './extract';
import { syncWorkspace } from './indexer';
import { PROTOCOL, PROTOCOL_VERSION } from './protocol';

export { syncWorkspace } from './indexer';
export { SERVER_INSTRUCTIONS } from './protocol';

const INLINE_SYNC = { maxDocuments: 12, deadlineMs: 8_000 };
const CANDIDATES = 40;
const MIN_SIMILARITY = 0.2;
// Function words of the languages agents and people mix here, already accent-folded.
const STOPWORDS = new Set(('a an and are as at be by can do does for from has have how i if in into is it its of on or that the there this to was we were what when where which who why with you '
  + 'al como con cual cuando de del donde e el en es esta este esto hay la las le les lo los mas me mi no nos o para pero por que quien se ser si son su sus te tu u un una y').split(' '));

type Background = (work: () => Promise<unknown>) => void;
let background: Background | undefined;
/** Tests replace the scheduler; production keeps the function alive with Next's `after`. */
export function setBackground(run: Background | undefined): void { background = run; }
async function defer(work: () => Promise<unknown>): Promise<void> {
  if (background) return background(work);
  try { (await import('next/server')).after(work); }
  catch { /* Outside a request there is nothing to keep alive; the next query catches up. */ }
}

/** Index what fits in the request budget and finish the rest after responding. */
async function freshen(workspaceIds: string[]): Promise<{ pendingDocuments: number }> {
  let pendingDocuments = 0;
  for (const workspaceId of workspaceIds) {
    const { pending } = await syncWorkspace(workspaceId, INLINE_SYNC);
    if (pending) { pendingDocuments += pending; await defer(() => syncWorkspace(workspaceId, { deadlineMs: 45_000 })); }
  }
  return { pendingDocuments };
}
/** Called after MCP writes so the index is usually current before the next question. */
export async function scheduleSync(target: { workspaceId: string } | { documentId: string }): Promise<void> {
  await defer(async () => {
    const workspaceId = 'workspaceId' in target ? target.workspaceId
      : (await getDb().select({ workspaceId: documents.workspaceId }).from(documents).where(eq(documents.id, target.documentId)))[0]?.workspaceId;
    if (workspaceId) await syncWorkspace(workspaceId, { deadlineMs: 45_000 });
  });
}

/**
 * Where a person may read content. Content tools need the role that may export
 * Markdown, so basic readers get nothing here. `ids` is absent when the whole
 * workspace is readable; otherwise it lists the pages and folders shared with
 * the person as an advanced reader or editor, and every query is confined to it.
 */
interface ReadScope { workspaceId: string; role: Role; ids?: Set<string> }
async function readScope(actor: Actor, workspaceId: string): Promise<ReadScope> {
  const member = await workspaceScope(actor, workspaceId);
  if (hasRole(member.memberRole, 'reader')) return { workspaceId, role: member.memberRole! };
  if (!member.shares.size) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  const { roles } = await reachableNodes(actor, workspaceId);
  const readable = [...roles].filter(([, role]) => hasRole(role, 'reader'));
  if (!readable.length) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
  return { workspaceId, role: readable.reduce<Role | undefined>((role, [, next]) => strongerRole(role, next), undefined)!, ids: new Set(readable.map(([id]) => id)) };
}
async function readScopes(actor: Actor, workspaceId?: string): Promise<ReadScope[]> {
  if (workspaceId) return [await readScope(actor, workspaceId)];
  const scopes: ReadScope[] = [];
  for (const workspace of await service.listWorkspaces(actor)) {
    try { scopes.push(await readScope(actor, workspace.id)); }
    catch (error) { if (!(error instanceof AppError)) throw error; }
  }
  return scopes;
}
const within = (scope: ReadScope, documentId: string) => !scope.ids || scope.ids.has(documentId);
const idList = (ids: Iterable<string>) => sql.join([...ids].map(id => sql`${id}`), sql`, `);

interface TreeNode { id: string; workspaceId: string; parentId: string | null; title: string; kind: 'page' | 'folder'; updatedAt: Date; revision: number }
interface Tree { nodes: TreeNode[]; byId: Map<string, TreeNode>; byTitle: Map<string, TreeNode[]>; path(id: string): string }
const isAgentsPage = (node: Pick<TreeNode, 'kind' | 'title'>) => node.kind === 'page' && normalizeKey(node.title).replace(/\.md$/, '') === 'agents';
async function instructionsOf(page: TreeNode) {
  const chunks = await getDb().select({ content: knowledgeChunks.content }).from(knowledgeChunks).where(eq(knowledgeChunks.documentId, page.id)).orderBy(knowledgeChunks.ordinal);
  const markdown = chunks.map(chunk => chunk.content).join('\n\n');
  return { documentId: page.id, markdown: markdown.slice(0, 8000), truncated: markdown.length > 8000 };
}
/**
 * Folder rules: the AGENTS pages that sit beside a page or in any folder above it (not the root one,
 * which is the workspace instructions), closest first. Only pages within the caller's read scope count.
 */
async function folderInstructions(tree: Tree, id: string, actor?: Actor) {
  const found: (Awaited<ReturnType<typeof instructionsOf>> & { folder: string; folderId: string })[] = [];
  const seen = new Set<string>();
  const node = tree.byId.get(id);
  for (let parent = node?.kind === 'folder' ? id : node?.parentId ?? null; parent && tree.byId.has(parent) && !seen.has(parent) && found.length < 3; parent = tree.byId.get(parent)!.parentId) {
    seen.add(parent);
    const page = tree.nodes.find(node => node.parentId === parent && node.id !== id && isAgentsPage(node));
    if (!page) continue;
    const folder = tree.byId.get(parent)!.title;
    if (actor) {
      // A direct read must work immediately, even before a new rules page has been indexed.
      const { document: current } = await documentAccess(actor, page.id, 'reader');
      if (current.parentId !== parent || !isAgentsPage(current)) continue;
      found.push({ documentId: page.id, markdown: current.searchText.slice(0, 8000), truncated: current.searchText.length > 8000, folder, folderId: parent });
    } else found.push({ ...await instructionsOf(page), folder, folderId: parent });
  }
  return found;
}
/** The live tree a person can read; nodes outside a partial scope do not exist for them. */
async function loadTree(scopes: ReadScope[]): Promise<Tree> {
  const workspaceIds = scopes.map(scope => scope.workspaceId);
  const partial = new Map(scopes.filter(scope => scope.ids).map(scope => [scope.workspaceId, scope.ids!]));
  const all = workspaceIds.length ? await getDb().select({ id: documents.id, workspaceId: documents.workspaceId, parentId: documents.parentId, title: documents.title, kind: documents.kind, updatedAt: documents.updatedAt, revision: documents.revision })
    .from(documents).where(and(inArray(documents.workspaceId, workspaceIds), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt))).orderBy(documents.createdAt) : [];
  return indexTree(all.filter(node => partial.get(node.workspaceId)?.has(node.id) ?? true));
}
function indexTree<T extends TreeNode>(nodes: T[]) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const byTitle = new Map<string, TreeNode[]>();
  for (const node of nodes) {
    const key = `${node.workspaceId}\u0000${normalizeKey(node.title)}`;
    byTitle.set(key, [...(byTitle.get(key) ?? []), node]);
  }
  return {
    nodes, byId, byTitle,
    path(id: string) {
      const titles: string[] = []; const seen = new Set<string>();
      for (let node = byId.get(id); node && !seen.has(node.id); node = node.parentId ? byId.get(node.parentId) : undefined) { seen.add(node.id); titles.unshift(node.title); }
      return titles.join(' / ');
    },
  };
}
const link = (node: { workspaceId: string; id: string }) => `/app?workspace=${encodeURIComponent(node.workspaceId)}&document=${encodeURIComponent(node.id)}`;
const reference = (tree: Tree, node: TreeNode) => ({ id: node.id, title: node.title, kind: node.kind, path: tree.path(node.id) });

interface ResolvedLink { from: string; sectionId: string; relation: string; label: string; targets: TreeNode[]; unresolvedTitle?: string }
/** Page-to-page edges with titles resolved against the live tree. */
async function loadLinks(workspaceId: string, tree: Tree): Promise<ResolvedLink[]> {
  const rows = await getDb().select({ from: knowledgeEdges.documentId, sectionId: knowledgeEdges.sectionId, relation: knowledgeEdges.relation, kind: knowledgeEdges.targetKind, key: knowledgeEdges.targetKey, label: knowledgeEdges.label })
    .from(knowledgeEdges).where(and(eq(knowledgeEdges.workspaceId, workspaceId), inArray(knowledgeEdges.targetKind, ['document', 'title'])));
  const links: ResolvedLink[] = [];
  for (const row of rows) {
    if (!tree.byId.has(row.from)) continue;
    if (row.kind === 'document') {
      const target = tree.byId.get(row.key);
      // An id from another workspace is never resolved or echoed back.
      if (target?.workspaceId === workspaceId) links.push({ ...row, targets: [target] });
    } else {
      const targets = tree.byTitle.get(`${workspaceId}\u0000${row.key}`) ?? [];
      links.push({ ...row, targets, ...(targets.length ? {} : { unresolvedTitle: row.label }) });
    }
  }
  return links;
}

// ── Vectors ────────────────────────────────────────────────────────────────
interface VectorIndex { stamp: string; ids: string[]; documentIds: string[]; vectors: Int8Array[] }
const vectorCache = new Map<string, VectorIndex>();
async function loadVectors(workspaceId: string, model: string): Promise<VectorIndex> {
  const db = getDb();
  const [state] = await db.select({ count: sql<number>`count(*)::int`, latest: sql<string | null>`max(${knowledgeDocuments.indexedAt})::text` }).from(knowledgeDocuments).where(eq(knowledgeDocuments.workspaceId, workspaceId));
  const stamp = `${model}|${state?.count ?? 0}|${state?.latest ?? ''}`;
  const key = workspaceId;
  const cached = vectorCache.get(key);
  if (cached?.stamp === stamp) { vectorCache.delete(key); vectorCache.set(key, cached); return cached; }
  const rows = await db.select({ id: knowledgeChunks.id, documentId: knowledgeChunks.documentId, embedding: knowledgeChunks.embedding }).from(knowledgeChunks)
    .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.documentId, knowledgeChunks.documentId))
    .where(and(eq(knowledgeChunks.workspaceId, workspaceId), eq(knowledgeDocuments.embeddingModel, model)));
  const index: VectorIndex = { stamp, ids: [], documentIds: [], vectors: [] };
  for (const row of rows) if (row.embedding) { index.ids.push(row.id); index.documentIds.push(row.documentId); index.vectors.push(dequantize(new Uint8Array(row.embedding))); }
  vectorCache.set(key, index);
  while (vectorCache.size > 8) vectorCache.delete(vectorCache.keys().next().value!);
  return index;
}

function queryTokens(query: string): string[] {
  const words = [...new Set(foldText(query).match(/[\p{L}\p{N}]+/gu) ?? [])];
  const useful = words.filter(word => word.length > 1 && !STOPWORDS.has(word));
  return (useful.length ? useful : words).slice(0, 16);
}

// ── Tools ──────────────────────────────────────────────────────────────────
type SearchInput = { query: string; workspaceId?: string; type?: string; tag?: string; authorKeys?: string[]; limit?: number };
async function searchScopes(actor: Actor, scopes: ReadScope[], input: SearchInput) {
    const workspaceIds = scopes.map(scope => scope.workspaceId);
    const scopeOf = new Map(scopes.map(scope => [scope.workspaceId, scope]));
    if (!workspaceIds.length || !input.query.trim()) return { results: [], semantic: false, index: { pendingDocuments: 0 } };
    const index = await freshen(workspaceIds);
    const db = getDb();
    const limit = Math.min(Math.max(input.limit ?? 8, 1), 25);

    let scope: Set<string> | undefined;
    if (input.type || input.tag) {
      const rows = await db.select({ id: knowledgeDocuments.documentId }).from(knowledgeDocuments).where(and(
        inArray(knowledgeDocuments.workspaceId, workspaceIds),
        input.type ? eq(knowledgeDocuments.docType, normalizeKey(input.type).replace(/[\s_]+/g, '-')) : undefined,
        input.tag ? sql`exists (select 1 from jsonb_array_elements_text(${knowledgeDocuments.tags}) tag where lower(tag) = ${input.tag.replace(/^#/, '').trim().toLowerCase()})` : undefined));
      scope = new Set(rows.map(row => row.id));
      if (!scope.size) return { results: [], semantic: false, index };
    }

    // Candidates come from both retrievers; the final order is decided below.
    const scores = new Map<string, { matched: Set<'semantic' | 'keywords'>; similarity?: number }>();
    const vote = (id: string, source: 'semantic' | 'keywords', value?: number) => {
      const entry = scores.get(id) ?? { matched: new Set() };
      entry.matched.add(source);
      if (value !== undefined) entry.similarity = value;
      scores.set(id, entry);
    };

    const tokens = queryTokens(input.query);
    if (tokens.length) {
      const vector = knowledgeSearchVector(sql`c.heading_path`, sql`c.content`);
      const tsquery = tokens.map(token => token.length >= 4 ? `'${token}':*` : `'${token}'`).join(' | ');
      const lexical = await db.execute<{ id: string }>(sql`
        select c.id from knowledge_chunks c, to_tsquery('simple', ${tsquery}) q
        where (${sql.join(scopes.map(readable => readable.ids
          ? sql`(c.workspace_id = ${readable.workspaceId} and c.document_id in (${idList(readable.ids)}))`
          : sql`c.workspace_id = ${readable.workspaceId}`), sql` or `)})
          ${scope ? sql`and c.document_id in (${idList(scope)})` : sql``}
          and ${vector} @@ q
        order by ts_rank_cd(${vector}, q) desc, c.id limit ${CANDIDATES}`);
      for (const row of lexical.rows) vote(row.id, 'keywords');
    }

    const embedded = await embedSafely([input.query], 'query');
    if (embedded) {
      const queryVector = dequantize(quantize(embedded.vectors[0]!));
      const scored: { id: string; value: number }[] = [];
      for (const readable of scopes) {
        const vectors = await loadVectors(readable.workspaceId, embedded.model);
        for (let position = 0; position < vectors.ids.length; position += 1) {
          if (!within(readable, vectors.documentIds[position]!)) continue;
          if (scope && !scope.has(vectors.documentIds[position]!)) continue;
          const value = similarity(queryVector, vectors.vectors[position]!);
          if (value >= MIN_SIMILARITY) scored.push({ id: vectors.ids[position]!, value });
        }
      }
      for (const entry of scored.sort((a, b) => b.value - a.value).slice(0, CANDIDATES)) vote(entry.id, 'semantic', entry.value);
    }
    if (!scores.size) return { results: [], semantic: Boolean(embedded), index };

    // A resolved contribution is a boolean signal, independent of the
    // first page of quotes. Leave the ordinary retrieval path unchanged.
    const prioritized = input.authorKeys?.length ? sql<boolean>`exists (
      select 1 from ${documentHighlights} h
      where h.document_id = ${documents.id} and h.workspace_id = ${documents.workspaceId} and h.deleted_at is null
        and ${inArray(sql`h.author->>'key'`, input.authorKeys)}
        and exists (select 1 from jsonb_array_elements(h.segments) s
          where s->>'sectionId' = ${knowledgeChunks.sectionId} and s->>'status' = 'resolved')
    )` : sql<boolean>`false`;
    // Access and trash are enforced again on the rows that are returned.
    const rows = (await db.select({
      prioritized,
      id: knowledgeChunks.id, documentId: documents.id, contentRevision: documents.contentRevision, annotationsRevision: documents.annotationsRevision, indexedAt: knowledgeDocuments.sourceUpdatedAt, workspaceId: documents.workspaceId, title: documents.title, updatedAt: documents.updatedAt,
      sectionId: knowledgeChunks.sectionId, heading: knowledgeChunks.headingPath, text: knowledgeChunks.content, ordinal: knowledgeChunks.ordinal,
      type: knowledgeDocuments.docType, status: knowledgeDocuments.status,
    }).from(knowledgeChunks)
      .innerJoin(documents, and(eq(documents.id, knowledgeChunks.documentId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)))
      .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.documentId, documents.id))
      .where(and(inArray(knowledgeChunks.id, [...scores.keys()]), inArray(documents.workspaceId, workspaceIds))))
      .filter(row => within(scopeOf.get(row.workspaceId)!, row.documentId));
    const tree = await loadTree(scopes.filter(readable => rows.some(row => row.workspaceId === readable.workspaceId)));
    // Meaning leads; keywords add in proportion to how much of the question a
    // section covers, so one common word cannot outrank a real semantic match
    // while an exact identifier still wins.
    const coverage = (text: string) => {
      const words = new Set(foldText(text).match(/[\p{L}\p{N}]+/gu) ?? []);
      const hit = (token: string) => words.has(token) || (token.length >= 4 && [...words].some(word => word.startsWith(token)));
      return tokens.length ? tokens.filter(hit).length / tokens.length : 0;
    };
    const rank = (row: { title: string; heading: string; text: string }, entry: { similarity?: number }) =>
      (entry.similarity ?? 0) + 0.35 * coverage(`${row.heading} ${row.text}`) ** 2 + 0.1 * coverage(row.title);
    const ranked = rows.map(row => ({ row, entry: scores.get(row.id)!, score: rank(row, scores.get(row.id)!) }))
      // With vectors available, a stray shared word is not an answer.
      .filter(({ score }) => !embedded || score >= 0.12)
      .sort((a, b) => b.score - a.score);
    // One result per section: its best fragments, in reading order, under the best score.
    const sections = new Map<string, typeof ranked>();
    for (const hit of ranked) {
      const key = `${hit.row.documentId}\u0000${hit.row.sectionId}`;
      const group = sections.get(key) ?? [];
      if (group.length < 3) group.push(hit);
      sections.set(key, group);
    }
    const fresh = (row: typeof rows[number]) => row.indexedAt.getTime() >= row.updatedAt.getTime();
    const weight = (row: typeof rows[number]) => row.prioritized && fresh(row) ? 2 : 1;
    const groups = [...sections.values()];
    if (input.authorKeys?.length) groups.sort(([a], [b]) => weight(b.row) * b.score - weight(a.row) * a.score);
    const perDocument = new Map<string, number>();
    const selected = groups
      .filter(([{ row }]) => { const seen = perDocument.get(row.documentId) ?? 0; perDocument.set(row.documentId, seen + 1); return seen < 3; })
      .slice(0, limit);
    // Only enrich authorized, fresh sections. Never store annotations or
    // visual preferences in the knowledge projection or its embeddings.
    const enriched = new Map<string, Awaited<ReturnType<typeof listHighlights>>>();
    for (const [{ row }] of selected) {
      if (!row.annotationsRevision || !row.contentRevision || !fresh(row)) continue;
      const key = JSON.stringify([row.documentId, row.sectionId]);
      const highlights = await listHighlights(actor, row.documentId, {
        expectedContentRevision: row.contentRevision, expectedAnnotationsRevision: row.annotationsRevision,
        sectionIds: [row.sectionId], authorKeys: input.authorKeys, limit: 8,
      });
      enriched.set(key, highlights);
    }
    const summary = (row: typeof rows[number]) => enriched.get(JSON.stringify([row.documentId, row.sectionId]));
    const results = selected.map(group => {
        const { row, score } = group[0]!;
        const best = Math.max(...group.map(hit => hit.entry.similarity ?? -1));
        return {
          documentId: row.documentId, workspaceId: row.workspaceId, title: row.title, path: tree.path(row.documentId), link: link({ workspaceId: row.workspaceId, id: row.documentId }) + '&section=' + encodeURIComponent(row.sectionId),
          sectionId: row.sectionId, heading: row.heading, text: [...group].sort((a, b) => a.row.ordinal - b.row.ordinal).map(hit => hit.row.text).join('\n\n'),
          ...(summary(row) && { highlights: summary(row) }),
          type: row.type, status: row.status, updatedAt: row.updatedAt,
          score: Number(score.toFixed(3)), matched: [...new Set(group.flatMap(hit => [...hit.entry.matched]))], ...(best >= 0 ? { similarity: Number(best.toFixed(3)) } : {}),
        };
      });
    return { results, semantic: Boolean(embedded), index };
}

export const knowledge = {
  async readDocument(actor: Actor, id: string) {
    const detail = await service.readDocument(actor, id);
    const tree = detail.parentId || detail.kind === 'folder' ? await loadTree([await readScope(actor, detail.workspaceId)]) : null;
    const highlights = detail.kind === 'page' ? await listHighlights(actor, id, { expectedContentRevision: detail.revision, limit: 10 }) : undefined;
    return { ...detail, ...(highlights && { highlights }), folderInstructions: tree ? await folderInstructions(tree, id, actor) : [] };
  },
  async search(actor: Actor, input: SearchInput) {
    return searchScopes(actor, await readScopes(actor, input.workspaceId), input);
  },

  /** A chat turn sees the open location and named alternatives in the member's readable tree. */
  async conversationLocations(actor: Actor, workspaceId: string, question: string, openId?: string, previousIds: readonly string[] = [], includeCurrentContent = true) {
    const tree = indexTree(await service.listDocuments(actor, workspaceId));
    const node = openId ? tree.byId.get(openId) : undefined;
    const locate = (item: typeof tree.nodes[number]) => ({ ...reference(tree, item), role: item.role });
    const named = documentsNamedIn(question, tree.nodes);
    const previousWrites = previousIds.flatMap(id => {
      const item = tree.byId.get(id);
      return item ? [{ ...locate(item), parentId: item.parentId && tree.byId.has(item.parentId) ? item.parentId : null }] : [];
    });
    const matches = { namedLocations: named.slice(0, 10).map(locate), moreNamedLocations: named.length > 10,
      ...(previousWrites.length > 0 && { previousWrites }) };
    if (!node) return { ...matches, openLocation: undefined };

    const parent = node.parentId ? tree.byId.get(node.parentId) : undefined;
    let content;
    if (includeCurrentContent && node.kind === 'page' && hasRole(node.role, 'reader')) {
      await freshen([workspaceId]);
      await documentAccess(actor, node.id, 'reader');
      [content] = await getDb().select({ summary: knowledgeDocuments.summary, outline: knowledgeDocuments.outline })
        .from(knowledgeDocuments).innerJoin(documents, eq(documents.id, knowledgeDocuments.documentId))
        .where(and(eq(documents.id, node.id), eq(knowledgeDocuments.sourceUpdatedAt, documents.updatedAt)));
    }
    return { ...matches, openLocation: { ...locate(node), link: link(node),
      parent: parent ? locate(parent) : null,
      children: tree.nodes.filter(item => item.parentId === node.id).slice(0, 6).map(({ id, title, kind }) => ({ id, title, kind })),
      summary: content?.summary, outline: content?.outline.slice(0, 6).map(({ sectionId, title }) => ({ sectionId, title: title.slice(0, 160) })),
    } };
  },

  /** Orientation for an agent arriving at a workspace: conventions, map, hubs, gaps and recent activity. */
  async guide(actor: Actor, workspaceId: string, documentId?: string) {
    const { listSkills } = await import('../skills/catalog');
    const catalog = await listSkills(actor,{ workspaceId,offset:0,includeInactive:false });
    const readable = await readScope(actor, workspaceId);
    const index = await freshen([workspaceId]);
    const db = getDb();
    const [workspace] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const tree = await loadTree([readable]);
    const meta = new Map((await db.select().from(knowledgeDocuments).where(eq(knowledgeDocuments.workspaceId, workspaceId))).map(row => [row.documentId, row]));
    const links = await loadLinks(workspaceId, tree);

    const children = new Map<string | null, TreeNode[]>();
    for (const node of tree.nodes) { const parent = node.parentId && tree.byId.has(node.parentId) ? node.parentId : null; children.set(parent, [...(children.get(parent) ?? []), node]); }
    const lines: string[] = [];
    const MAX_LINES = 400;
    const walk = (parent: string | null, depth: number) => {
      for (const node of children.get(parent) ?? []) {
        if (lines.length >= MAX_LINES) return;
        const info = meta.get(node.id);
        const labels = [node.kind === 'folder' ? 'folder' : info?.docType, info?.status].filter(Boolean).join(', ');
        lines.push(`${'  '.repeat(depth)}- ${node.title}${labels ? ` [${labels}]` : ''} (id: ${node.id})${info?.summary ? ` — ${info.summary.slice(0, 140)}` : ''}`);
        walk(node.id, depth + 1);
      }
    };
    walk(null, 0);

    const inbound = new Map<string, Set<string>>();
    const missing = new Map<string, { title: string; referencedBy: Set<string> }>();
    for (const edge of links) {
      for (const target of edge.targets) if (target.id !== edge.from) inbound.set(target.id, (inbound.get(target.id) ?? new Set()).add(edge.from));
      if (edge.unresolvedTitle) {
        const key = normalizeKey(edge.unresolvedTitle);
        const entry = missing.get(key) ?? { title: edge.unresolvedTitle, referencedBy: new Set<string>() };
        entry.referencedBy.add(edge.from); missing.set(key, entry);
      }
    }
    const count = (values: (string | null | undefined)[]) => Object.fromEntries([...values.reduce((map, value) => value ? map.set(value, (map.get(value) ?? 0) + 1) : map, new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 20));
    const pages = tree.nodes.filter(node => node.kind === 'page');
    const agents = tree.nodes.find(node => !node.parentId && isAgentsPage(node));
    const instructions = agents ? await instructionsOf(agents) : null;
    if (documentId && !tree.byId.has(documentId)) throw new AppError('not_found', 'No se encontró el documento.', 404);
    const folders = documentId ? await folderInstructions(tree, documentId) : [];
    return {
      // `shared`: only some pages and folders of this workspace were shared with the user; the rest does not appear anywhere.
      workspace: { ...workspace, role: readable.role, access: readable.ids ? 'shared' : 'member' },
      protocol: { version: PROTOCOL_VERSION, markdown: PROTOCOL },
      workspaceInstructions: instructions ?? (readable.ids ? 'No AGENTS page is among the pages shared with you in this workspace.' : 'No root page titled AGENTS exists yet. Create one to give agents standing instructions for this workspace.'),
      ...(documentId && { folderInstructions: folders }),
      stats: {
        pages: pages.length, folders: tree.nodes.length - pages.length,
        types: count(pages.map(page => meta.get(page.id)?.docType ?? 'untyped')), statuses: count(pages.map(page => meta.get(page.id)?.status)),
        tags: count(pages.flatMap(page => meta.get(page.id)?.tags ?? [])),
      },
      map: lines.join('\n') + (tree.nodes.length > lines.length ? `\n… ${tree.nodes.length - lines.length} more nodes; use list_documents for the full tree.` : ''),
      ...(catalog.skills.length && { skills:catalog.skills, nextSkillOffset:catalog.nextOffset }),
      hubs: [...inbound].sort((a, b) => b[1].size - a[1].size).slice(0, 10).map(([id, sources]) => ({ ...reference(tree, tree.byId.get(id)!), linkedFrom: sources.size })),
      missingPages: [...missing.values()].sort((a, b) => b.referencedBy.size - a.referencedBy.size).slice(0, 20).map(entry => ({ title: entry.title, referencedBy: [...entry.referencedBy].slice(0, 5).map(id => reference(tree, tree.byId.get(id)!)) })),
      recentChanges: (await knowledge.recentChanges(actor, { workspaceId })).changes.slice(0, 10),
      index,
    };
  },

  /** Everything around one page: declared metadata, outline, graph neighbours and similar pages. */
  async context(actor: Actor, id: string) {
    const [document] = await getDb().select().from(documents).where(and(eq(documents.id, id), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt)));
    if (!document) throw new AppError('not_found', 'No se encontró el documento.', 404);
    const readable = await readScope(actor, document.workspaceId);
    if (!within(readable, id)) throw new AppError('forbidden', 'No tienes permiso para realizar esta operación.', 403);
    const index = await freshen([document.workspaceId]);
    const db = getDb();
    const tree = await loadTree([readable]);
    const node = tree.byId.get(id);
    if (!node) throw new AppError('not_found', 'No se encontró el documento.', 404);
    const [info] = await db.select().from(knowledgeDocuments).where(eq(knowledgeDocuments.documentId, id));
    const links = await loadLinks(document.workspaceId, tree);
    const entities = await db.select({ kind: knowledgeEdges.targetKind, name: knowledgeEdges.label, key: knowledgeEdges.targetKey }).from(knowledgeEdges)
      .where(and(eq(knowledgeEdges.documentId, id), inArray(knowledgeEdges.targetKind, ['code', 'url']))).limit(200);

    const similar: { id: string; value: number }[] = [];
    if (info?.embeddingModel) {
      const vectors = await loadVectors(document.workspaceId, info.embeddingModel);
      const centroids = new Map<string, Float32Array>();
      vectors.vectors.forEach((vector, position) => {
        const sum = centroids.get(vectors.documentIds[position]!) ?? new Float32Array(vector.length);
        for (let dimension = 0; dimension < vector.length; dimension += 1) sum[dimension]! += vector[dimension]!;
        centroids.set(vectors.documentIds[position]!, sum);
      });
      const own = centroids.get(id);
      if (own) {
        const target = dequantize(quantize(own));
        for (const [other, centroid] of centroids) {
          if (other === id || !tree.byId.has(other)) continue;
          const value = similarity(target, dequantize(quantize(centroid)));
          if (value >= 0.35) similar.push({ id: other, value });
        }
      }
    }
    const section = (sectionId: string, documentId: string) => sectionId === 'preamble' ? {} : { sectionId, ...(documentId === id ? { heading: info?.outline.find(entry => entry.sectionId === sectionId)?.title } : {}) };
    return {
      document: {
        id, workspaceId: document.workspaceId, title: document.title, kind: document.kind, path: tree.path(id), link: link(document),
        metadataRevision: document.revision, updatedAt: document.updatedAt,
        type: info?.docType ?? null, status: info?.status ?? null, tags: info?.tags ?? [], summary: info?.summary ?? '', fields: info?.fields ?? {}, chars: info?.chars ?? 0,
      },
      ...(document.kind === 'page' && { highlights: await listHighlights(actor, id, { limit: 1 }) }),
      outline: info?.outline ?? [],
      folderInstructions: await folderInstructions(tree, id),
      parent: node.parentId && tree.byId.has(node.parentId) ? reference(tree, tree.byId.get(node.parentId)!) : null,
      children: tree.nodes.filter(child => child.parentId === id).map(child => reference(tree, child)),
      outgoing: links.filter(edge => edge.from === id).map(edge => ({
        relation: edge.relation, ...section(edge.sectionId, id),
        ...(edge.targets.length ? { targets: edge.targets.map(target => reference(tree, target)) } : { missingPage: edge.unresolvedTitle }),
      })),
      backlinks: links.filter(edge => edge.from !== id && edge.targets.some(target => target.id === id)).map(edge => ({ relation: edge.relation, from: reference(tree, tree.byId.get(edge.from)!), ...section(edge.sectionId, edge.from) })),
      entities: [...new Map(entities.map(entity => [`${entity.kind}:${entity.key}`, { kind: entity.kind, name: entity.kind === 'url' ? entity.key : entity.name }])).values()],
      similar: similar.sort((a, b) => b.value - a.value).slice(0, 8).map(entry => ({ ...reference(tree, tree.byId.get(entry.id)!), similarity: Number(entry.value.toFixed(3)) })),
      index,
    };
  },

  /**
   * Without `name`: the most referenced identifiers, tags and URLs of a workspace.
   * With `name`: every page and section that mentions a matching entity.
   */
  async entities(actor: Actor, input: { workspaceId: string; name?: string; kind?: 'code' | 'tag' | 'url' }) {
    const readable = await readScope(actor, input.workspaceId);
    const index = await freshen([input.workspaceId]);
    const db = getDb();
    const kinds = input.kind ? [input.kind] : ['code', 'tag', 'url'] as const;
    const live = and(eq(knowledgeEdges.workspaceId, input.workspaceId), inArray(knowledgeEdges.targetKind, [...kinds]), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt),
      readable.ids ? inArray(knowledgeEdges.documentId, [...readable.ids]) : undefined);
    if (!input.name?.trim()) {
      const pagesCount = sql<number>`count(distinct ${knowledgeEdges.documentId})::int`;
      const top = await db.select({ kind: knowledgeEdges.targetKind, key: knowledgeEdges.targetKey, name: sql<string>`min(${knowledgeEdges.label})`, pages: pagesCount })
        .from(knowledgeEdges).innerJoin(documents, eq(documents.id, knowledgeEdges.documentId)).where(live)
        .groupBy(knowledgeEdges.targetKind, knowledgeEdges.targetKey).orderBy(desc(pagesCount), knowledgeEdges.targetKey).limit(100);
      return { entities: top.map(row => ({ kind: row.kind, name: row.kind === 'url' ? row.key : row.name, pages: row.pages })), index };
    }
    const needle = normalizeKey(input.name).replace(/[\\%_]/g, '\\$&');
    const rows = await db.select({ kind: knowledgeEdges.targetKind, key: knowledgeEdges.targetKey, name: knowledgeEdges.label, documentId: knowledgeEdges.documentId, sectionId: knowledgeEdges.sectionId, outline: knowledgeDocuments.outline })
      .from(knowledgeEdges).innerJoin(documents, eq(documents.id, knowledgeEdges.documentId)).innerJoin(knowledgeDocuments, eq(knowledgeDocuments.documentId, documents.id))
      .where(and(live, sql`${knowledgeEdges.targetKey} like ${'%' + needle + '%'}`))
      .orderBy(sql`(${knowledgeEdges.targetKey} = ${normalizeKey(input.name)}) desc`, knowledgeEdges.targetKey).limit(300);
    const tree = await loadTree([readable]);
    const grouped = new Map<string, { kind: string; name: string; mentions: { document: ReturnType<typeof reference>; sectionId: string; heading?: string }[] }>();
    for (const row of rows) {
      const node = tree.byId.get(row.documentId);
      if (!node) continue;
      const entry = grouped.get(`${row.kind}:${row.key}`) ?? { kind: row.kind, name: row.kind === 'url' ? row.key : row.name, mentions: [] };
      entry.mentions.push({ document: reference(tree, node), sectionId: row.sectionId, heading: row.outline.find(item => item.sectionId === row.sectionId)?.title || undefined });
      grouped.set(`${row.kind}:${row.key}`, entry);
    }
    return { entities: [...grouped.values()].slice(0, 25), index };
  },

  /** Who changed which pages since a moment in time, from the persisted block attribution. */
  async recentChanges(actor: Actor, input: { workspaceId: string; since?: string }) {
    const readable = await readScope(actor, input.workspaceId);
    const since = input.since ? new Date(input.since) : new Date(Date.now() - 7 * 86_400_000);
    if (Number.isNaN(since.getTime())) throw new AppError('invalid_input', 'La fecha «since» no es válida. Usa ISO 8601.', 400);
    // Grouped by identity key, not by visible name: two agents from the same app share a name but not a key.
    const rows = await getDb().execute<{ document_id: string; key: string; kind: string; name: string; blocks: number; last: string }>(sql`
      select e.document_id, e.actor_key as key, e.actor_kind as kind,
        case when bool_or(e.user_id is null) and e.actor_kind = 'human' then 'Cuenta eliminada'
          else (array_agg(e.name order by e.edited_at desc))[1] end as name,
        count(*)::int as blocks, max(e.edited_at)::text as last
      from document_block_editors e join documents d on d.id = e.document_id
      where d.workspace_id = ${input.workspaceId} and d.scriba_memory_owner is null and d.deleted_at is null and e.edited_at >= ${since.toISOString()}::timestamptz
        ${readable.ids ? sql`and d.id in (${idList(readable.ids)})` : sql``}
      group by 1, 2, 3 order by max(e.edited_at) desc limit 300`);
    const tree = await loadTree([readable]);
    const changes = new Map<string, { document: ReturnType<typeof reference>; link: string; lastEditedAt: string; created: boolean; editors: { key: string; name: string; kind: string; blocksChanged: number; lastEditedAt: string }[] }>();
    const created = new Set((await getDb().select({ id: documents.id }).from(documents).where(and(eq(documents.workspaceId, input.workspaceId), isNull(documents.scribaMemoryOwner), isNull(documents.deletedAt), sql`${documents.createdAt} >= ${since.toISOString()}::timestamptz`))).map(row => row.id));
    for (const row of rows.rows) {
      const node = tree.byId.get(row.document_id);
      if (!node) continue;
      const last = new Date(row.last).toISOString();
      const entry = changes.get(node.id) ?? { document: reference(tree, node), link: link(node), lastEditedAt: last, created: created.has(node.id), editors: [] };
      entry.editors.push({ key: row.key, name: row.name, kind: row.kind, blocksChanged: row.blocks, lastEditedAt: last });
      changes.set(node.id, entry);
    }
    return { since: since.toISOString(), changes: [...changes.values()].slice(0, 50) };
  },

  /** Token-efficient read: only the requested sections, with the hashes `edit_section` expects. */
  async readSections(actor: Actor, input: { id: string; sectionIds: string[] }) {
    const detail = await service.readDocument(actor, input.id);
    const wanted = new Set(input.sectionIds);
    const sections = detail.sections.filter(section => wanted.has(section.id));
    return {
      id: detail.id, title: detail.title, workspaceId: detail.workspaceId, revision: detail.revision, metadataRevision: detail.metadataRevision, sections,
      ...(detail.kind === 'page' && { highlights: await listHighlights(actor, input.id, {
        expectedContentRevision: detail.revision, sectionIds: sections.map(s => s.id), limit: 20,
      }) }),
      missingSectionIds: input.sectionIds.filter(sectionId => !sections.some(section => section.id === sectionId)),
      availableSections: detail.sections.map(section => ({ id: section.id, title: section.title })),
    };
  },
};
