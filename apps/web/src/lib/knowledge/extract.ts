import { createHash } from 'node:crypto';
import { KNOWLEDGE_FOLD_FROM, KNOWLEDGE_FOLD_TO } from '@amate/db';
import { decodeSkillText, type SkillFormat, AGENT_BLOCK_LANGUAGE, decodeAppRef, decodeVoiceNote, parseMarkdown, serializeMarkdown, decodeDatabase, databaseText, type DocumentSection } from '@amate/editor';

/** Bump to make every page stale after changing extraction or chunking. */
export const KNOWLEDGE_ENGINE_VERSION = 8;
// The embedding model reads roughly the first 1 500 characters; smaller chunks keep vectors faithful.
const MAX_CHUNK_CHARS = 1000;
const MAX_EDGES = 400;
const RESERVED_FIELDS = new Set(['type', 'status', 'tags', 'summary']);

export type EdgeKind = 'document' | 'title' | 'code' | 'tag' | 'url';
export interface ExtractedEdge { sectionId: string; relation: string; targetKind: EdgeKind; targetKey: string; label: string }
export interface ExtractedChunk { sectionId: string; headingPath: string; ordinal: number; content: string; embeddingText: string; embeddingHash: string }
export interface OutlineEntry { sectionId: string; title: string; level: number; chars: number }
export interface DocumentAnalysis {
  contentHash: string; docType: string | null; status: string | null; summary: string; tags: string[];
  fields: Record<string, string>; outline: OutlineEntry[]; chars: number; chunks: ExtractedChunk[]; edges: ExtractedEdge[];
}

type Node = { type?: string; text?: string; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: Node[] };
interface Inline { text: string; href?: string; code?: boolean }

export const sha = (value: string): string => createHash('sha256').update(value).digest('hex');
/** Case, accent and spacing-insensitive key used to match titles, tags and terms. */
export function normalizeKey(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}
/** Lower-case and fold accents exactly as the keyword index does. */
export function foldText(value: string): string {
  return value.toLowerCase().replace(/\P{ASCII}/gu, char => { const index = KNOWLEDGE_FOLD_FROM.indexOf(char); return index < 0 ? char : KNOWLEDGE_FOLD_TO[index]!; });
}
const fieldKey = (value: string): string => normalizeKey(value).replace(/[\s_]+/g, '-');

/** A link into this app's document view carries the stable document id. */
export function linkedDocumentId(href: string): string | undefined {
  try {
    const url = new URL(href, 'https://amate.invalid');
    if (url.pathname.replace(/\/$/, '') !== '/app') return;
    const id = url.searchParams.get('document');
    return id && /^[A-Za-z0-9_-]{1,200}$/.test(id) ? id : undefined;
  } catch { return; }
}

function inlines(node: Node, out: Inline[] = []): Inline[] {
  if (node.type === 'text' && node.text) {
    const link = node.marks?.find(mark => mark.type === 'link');
    out.push({ text: node.text, code: node.marks?.some(mark => mark.type === 'code'), href: typeof link?.attrs?.href === 'string' ? link.attrs.href : undefined });
  } else if (node.type === 'hardBreak') out.push({ text: '\n' });
  else for (const child of node.content ?? []) inlines(child, out);
  return out;
}

const isAgentBlock = (node: Node): boolean => node.type === 'codeBlock' && node.attrs?.language === AGENT_BLOCK_LANGUAGE;
/**
 * The lines of an agent block, one paragraph each, so that fields, links and
 * code spans mean there exactly what they mean in the body of the page.
 */
function agentLines(node: Node): Node[] {
  const lines = (node.content ?? []).map(part => part.text ?? '').join('').split('\n').map(line => line.trim().replace(/^[-*+]\s+/, '')).filter(Boolean);
  try { return (parseMarkdown(lines.join('\n\n')) as Node).content ?? []; }
  catch { return lines.map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] })); }
}

interface TextBlock { node: Node; table: boolean; agent: boolean }
/**
 * Text-bearing blocks, in order, with their container. Code blocks are
 * prose-free and skipped, except a top-level agent block: its lines are metadata.
 */
function textBlocks(node: Node, out: TextBlock[] = [], table = false, agent = false): TextBlock[] {
  if (node.type === 'codeBlock') return out;
  if (node.type === 'paragraph' || node.type === 'heading') out.push({ node, table, agent });
  else for (const child of node.content ?? []) {
    if (node.type === 'doc' && isAgentBlock(child)) for (const line of agentLines(child)) textBlocks(line, out, table, true);
    else textBlocks(child, out, table || node.type === 'table', agent);
  }
  return out;
}

const FIELD_LINE = /^\s*([A-Za-z][A-Za-z0-9 _-]{0,40})::(?:\s+(.*))?$/;
/** Readable text of a paragraph, or '' when it only declares fields. */
function proseOf(node: Node): string {
  const full = inlines(node).map(part => part.text).join('');
  if (!full.split('\n').some(line => line.trim() && !FIELD_LINE.test(line))) return '';
  return full.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_all, target: string, alias?: string) => (alias ?? target).trim()).replace(/\s+/g, ' ').trim();
}

/** Column names of the first table: the fallback description of a page that is only a table. */
function tableHeader(node: Node): string {
  if (node.type === 'applicationBlock') return decodeAppRef(node.attrs?.reference).title;
  if (node.type === 'databaseBlock') return decodeDatabase(node.attrs?.spec).name;
  if (node.type !== 'table') { for (const child of node.content ?? []) { const found = tableHeader(child); if (found) return found; } return ''; }
  return (node.content?.[0]?.content ?? []).map(cell => inlines(cell).map(part => part.text).join('').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ');
}

/**
 * Whether a code span names something worth looking up. People also put
 * colours, Markdown samples, numbers and whole sentences in backticks; as
 * entities those only bury the identifiers.
 */
export function isEntity(term: string): boolean {
  if (term.length < 2 || term.length > 80 || term.includes('\n')) return false;
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(term)) return false;
  if (!/\p{L}/u.test(term)) return /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/.test(term);
  if (/^(?:#{1,6}|[-*+>]|\d+[.)])\s/.test(term) || /^(?:\*\*|__|~~|\||!?\[)/.test(term)) return false;
  return term.split(/\s+/).length <= 6;
}

/** Markdown escapes are noise for retrieval: `\[\[x\]\]` and `snake\_case` read worse than the text. */
function unescape(markdown: string): string {
  let fenced = false;
  return markdown.split('\n').map(line => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
    return fenced ? line : line.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');
  }).join('\n');
}

/**
 * Cut a section into retrieval chunks. Its heading never stands alone: it
 * travels with the first chunk, and a section with no body yields nothing
 * (its title is already in the outline and in its subsections' heading path).
 */
function splitChunks(markdown: string, headed: boolean): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && !line.trim()) { if (current.length) blocks.push(current.join('\n')); current = []; } else current.push(line);
  }
  if (current.length) blocks.push(current.join('\n'));
  const heading = headed && /^#{1,6}\s/.test(blocks[0] ?? '') && !blocks[0]!.includes('\n') ? blocks.shift()! : '';
  const chunks: string[] = [];
  let buffer = '';
  const flush = () => { if (buffer.trim()) chunks.push(buffer.trim()); buffer = ''; };
  for (const block of blocks) {
    if (buffer && buffer.length + block.length + 2 > MAX_CHUNK_CHARS) flush();
    if (block.length <= MAX_CHUNK_CHARS) { buffer = buffer ? `${buffer}\n\n${block}` : block; continue; }
    // A single oversized block (long table or code) is cut on line boundaries.
    for (const line of block.split('\n')) {
      if (buffer && buffer.length + line.length + 1 > MAX_CHUNK_CHARS) flush();
      for (let offset = 0; offset < line.length || offset === 0; offset += MAX_CHUNK_CHARS) {
        const piece = line.slice(offset, offset + MAX_CHUNK_CHARS);
        buffer = buffer ? `${buffer}\n${piece}` : piece;
        if (buffer.length >= MAX_CHUNK_CHARS) flush();
      }
    }
    flush();
  }
  flush();
  if (heading && chunks.length) chunks[0] = `${heading}\n\n${chunks[0]}`;
  return chunks;
}

/**
 * Derive metadata, retrieval chunks and graph edges from a page. Pure and
 * deterministic: the same title and sections always yield the same analysis.
 */
export function analyzeDocument(title: string, sections: DocumentSection[], format?: SkillFormat | null): DocumentAnalysis {
  const fields: Record<string, string> = {};
  const edges = new Map<string, ExtractedEdge>();
  const chunks: ExtractedChunk[] = [];
  const outline: OutlineEntry[] = [];
  const trail: { level: number; title: string }[] = [];
  // Summary candidates, best first: the paragraph the page opens with, its headings, a list item, a table's columns.
  let lead = '';
  let opened = false;
  let prose1 = '';
  let columns = '';
  let chars = 0;
  const addEdge = (edge: ExtractedEdge) => {
    if (!edge.targetKey || edge.targetKey.length > 300 || edges.size >= MAX_EDGES) return;
    const key = `${edge.sectionId}\u0000${edge.relation}\u0000${edge.targetKind}\u0000${edge.targetKey}`;
    if (!edges.has(key)) edges.set(key, { ...edge, label: edge.label.slice(0, 200) });
  };

  for (const section of sections) {
    const json = (format && format !== 'binary' ? decodeSkillText(section.markdown,format,title) : parseMarkdown(section.markdown)) as Node;
    const first = json.content?.[0];
    const level = section.id === 'preamble' ? 0 : Number(first?.type === 'heading' ? first.attrs?.level ?? 1 : 1);
    if (level > 0) {
      while (trail.length && trail[trail.length - 1]!.level >= level) trail.pop();
      trail.push({ level, title: section.title });
    }
    const headingPath = level > 0 ? trail.map(entry => entry.title).join(' › ') : '';
    const blocks = json.content ?? [];
    const readable = blocks.some(node => node.type === 'databaseBlock' || node.type === 'applicationBlock' || node.type === 'voiceNote') ? blocks.map(node =>
      node.type === 'voiceNote' ? decodeVoiceNote(node.attrs?.voice).transcript.replace(/\s+/g, ' ') :
      node.type === 'applicationBlock' ? decodeAppRef(node.attrs?.reference).title :
      node.type === 'databaseBlock' ? databaseText(decodeDatabase(node.attrs?.spec)) : serializeMarkdown({ type: 'doc', content: [node] })).join('\n\n') : section.markdown;
    const body = unescape(readable).trim();
    chars += body.length;
    if (level > 0 || body) outline.push({ sectionId: section.id, title: level > 0 ? section.title : '', level, chars: body.length });

    if (!columns) columns = tableHeader(json);
    // A page opens with running text only if nothing but headings and fields comes before it.
    for (const node of opened ? [] : json.content ?? []) {
      if (node.type === 'heading' || node.type === 'horizontalRule' || isAgentBlock(node)) continue;
      const texts = textBlocks(node).map(block => proseOf(block.node)).filter(Boolean);
      if (!texts.length && node.type !== 'table' && node.type !== 'codeBlock') continue;
      if (node.type === 'paragraph' || node.type === 'blockquote') lead = texts[0] ?? '';
      opened = true;
      break;
    }
    for (const { node: block, table, agent } of textBlocks(json)) {
      const parts = inlines(block);
      // Code spans are blanked so `[[x]]` inside code is not read as a link.
      const plain = parts.map(part => part.code ? ' '.repeat(part.text.length) : part.text).join('');
      const full = parts.map(part => part.text).join('');
      const lines: { start: number; end: number; relation: string }[] = [];
      let offset = 0;
      let prose = false;
      for (const line of full.split('\n')) {
        const match = block.type === 'paragraph' ? FIELD_LINE.exec(line) : null;
        const key = match ? fieldKey(match[1]!) : '';
        if (match && key) {
          const value = (match[2] ?? '').trim();
          if (!(key in fields) && Object.keys(fields).length < 40) fields[key] = value.slice(0, 400);
        } else if (line.trim()) prose = true;
        lines.push({ start: offset, end: offset + line.length, relation: key && !RESERVED_FIELDS.has(key) ? key : 'links_to' });
        offset += line.length + 1;
      }
      const relationAt = (position: number) => lines.find(line => position >= line.start && position <= line.end)?.relation ?? 'links_to';
      if (prose && block.type === 'paragraph' && !table && !agent && !prose1) prose1 = proseOf(block);

      for (const match of plain.matchAll(/\[\[([^[\]|\n]{1,200})(?:\|([^[\]\n]{0,200}))?\]\]/g)) {
        const target = match[1]!.trim();
        addEdge({ sectionId: section.id, relation: relationAt(match.index), targetKind: 'title', targetKey: normalizeKey(target), label: target });
      }
      let position = 0;
      for (const part of parts) {
        const relation = relationAt(position);
        if (part.href) {
          const id = linkedDocumentId(part.href);
          if (id) addEdge({ sectionId: section.id, relation, targetKind: 'document', targetKey: id, label: part.text });
          else if (/^https?:/i.test(part.href)) addEdge({ sectionId: section.id, relation, targetKind: 'url', targetKey: part.href.replace(/#.*$/, '').slice(0, 300), label: part.text });
        } else if (part.code) {
          const term = part.text.trim();
          if (isEntity(term)) addEdge({ sectionId: section.id, relation: 'mentions', targetKind: 'code', targetKey: normalizeKey(term), label: term });
        }
        position += part.text.length;
      }
    }

    splitChunks(body, level > 0).forEach(content => {
      const embeddingText = `${[title, headingPath].filter(Boolean).join(' › ')}\n${content}`.slice(0, 2000);
      chunks.push({ sectionId: section.id, headingPath, ordinal: chunks.length, content, embeddingText, embeddingHash: sha(embeddingText) });
    });
  }

  // A page without body text is still discoverable by its title and headings.
  if (!chunks.length) {
    const content = [title, ...outline.map(entry => entry.title)].filter(Boolean).join('\n').slice(0, MAX_CHUNK_CHARS);
    chunks.push({ sectionId: 'preamble', headingPath: '', ordinal: 0, content, embeddingText: content, embeddingHash: sha(content) });
  }
  // Without an opening paragraph, the headings say more about a page than a sentence from its middle.
  const headings = outline.filter(entry => entry.level > 0);
  const top = [...new Set(headings.map(entry => entry.level))].sort().map(level => headings.filter(entry => entry.level === level)).find(group => group.length > 1) ?? headings;
  const contents = top.length > 1 ? top.map(entry => entry.title).join(' · ') : '';
  const tags = [...new Set((fields.tags ?? '').split(/[,;]/).map(tag => tag.replace(/^#/, '').trim()).filter(Boolean))].slice(0, 30);
  for (const tag of tags) addEdge({ sectionId: 'preamble', relation: 'tagged', targetKind: 'tag', targetKey: normalizeKey(tag), label: tag });
  return {
    contentHash: sha(JSON.stringify([KNOWLEDGE_ENGINE_VERSION, title, sections.map(section => [section.id, section.hash])])),
    docType: fields.type ? fieldKey(fields.type).slice(0, 40) : null, status: fields.status ? fieldKey(fields.status).slice(0, 40) : null,
    summary: (fields.summary || lead || contents || prose1 || columns).slice(0, 280), tags, fields, outline, chars, chunks, edges: [...edges.values()],
  };
}
