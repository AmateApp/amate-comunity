import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { JSONContent } from '@tiptap/core';
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from 'y-prosemirror';
import * as Y from 'yjs';
import { documentSchema, InvalidMarkdownError, parseMarkdown, serializeMarkdown, validateDocumentJson } from './schema';
import { applyDatabaseChanges, databaseHash, databaseProperties, newDatabase, rowsForView, type PageDatabase, type CreateDatabaseInput, type ReadDatabaseInput, type UpdateDatabaseInput } from './database';
import { databaseBlock, decodeDatabase } from './database-block';
import { validateCollaborationRoots } from './collaboration-metadata';
import { assignBlockIds, blockContentJson, getDocumentBlockId, getDocumentBlockIds } from './block-ids';
import { decodeSkillText, type SkillFormat } from './skill-codec';
import { reconcileBlockIds } from './block-reconciliation';

export * from './schema';
export * from './skill-codec';
export * from './skill-nodes';
export * from './application';
export * from './application-block';
export * from './database';
export * from './database-calculations';
export * from './database-block';
export * from './images';
export * from './voice-note';
export * from './blocks';
export * from './highlights';
export * from './block-ids';
export * from './collaboration-protocol';
export { POSITION_MIGRATIONS_FIELD } from './collaboration-metadata';

export const DOCUMENT_FIELD = 'default';

export interface DocumentSection {
  id: string;
  title: string;
  hash: string;
  markdown: string;
}

export interface DocumentView {
  markdown: string;
  revision: string;
  sections: DocumentSection[];
}

export interface DocumentBlock {
  id: string;
  /** Internal XML identity; permits rejecting identity-only rewrites on the server. */
  crdtId: string;
  type: string;
  markdown: string;
  /** Visible content and attributes, excluding section/block identities and order. */
  hash: string;
  index: number;
}

export class DocumentConflictError extends Error {
  readonly code = 'conflict';
  constructor(message = 'El documento cambió. Léelo de nuevo antes de editar.') {
    super(message); this.name = 'DocumentConflictError';
  }
}

const hash = (value: string): string => bytesToHex(sha256(new TextEncoder().encode(value)));

function validateXmlStorage(fragment: Y.XmlFragment): void {
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlText) {
      // Text marks live in formatting deltas. The independent Y.Text map and
      // embedded objects have no Markdown representation and must not be hidden.
      if (child._map.size !== 0 || child.toDelta().some((delta: { insert?: unknown }) => typeof delta.insert !== 'string')) {
        throw new InvalidMarkdownError('El texto contiene atributos o datos incrustados no permitidos.');
      }
    } else if (child instanceof Y.XmlElement) {
      validateXmlStorage(child);
    } else {
      throw new InvalidMarkdownError('La estructura XML contiene un tipo de datos no permitido.');
    }
  }
}

export function jsonDocument(document: Y.Doc): JSONContent {
  const fragment = document.getXmlFragment(DOCUMENT_FIELD);
  if (fragment._map.size !== 0) throw new InvalidMarkdownError('La raíz del documento no admite atributos ni datos de mapa.');
  validateXmlStorage(fragment);
  if (!fragment.length) return { type: 'doc', content: [{ type: 'paragraph' }] };
  // The newer root-node helper repairs invalid CRDT nodes by deleting them. Reads must
  // stay pure, so validate the lossless JSON projection before normalizing the schema.
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  validateDocumentJson(json);
  const identities = getDocumentBlockIds(document);
  if (new Set(identities).size !== identities.length) throw new InvalidMarkdownError('Los identificadores de bloque deben ser únicos.');
  return documentSchema.nodeFromJSON(json).toJSON() as JSONContent;
}

export function validateDocument(document: Y.Doc): void {
  validateCollaborationRoots(document);
  if (document.store.pendingStructs || document.store.pendingDs) {
    throw new Error('La actualización está incompleta. Vuelve a sincronizar el documento.');
  }
  const json = jsonDocument(document);
  if (new TextEncoder().encode(serializeMarkdown(json)).length > 2 * 1024 * 1024) {
    throw new InvalidMarkdownError('El documento supera el límite de 2 MiB.');
  }
}

/** Stable fallback for older/offline clients that have not assigned a heading attribute yet. */
function sectionId(node: JSONContent, element: unknown, index: number): string {
  if (typeof node.attrs?.sectionId === 'string' && node.attrs.sectionId) return node.attrs.sectionId;
  const identity = (element as { _item?: { id?: { client: number; clock: number } } })?._item?.id;
  return identity ? `node-${identity.client}-${identity.clock}` : `section-${index}`;
}

function text(node: JSONContent): string {
  return node.text ?? (node.content ?? []).map(text).join('');
}

interface SectionRange extends DocumentSection { start: number; end: number }

export function sectionRanges(document: Y.Doc, json = jsonDocument(document)): SectionRange[] {
  const nodes = json.content ?? [];
  const elements = document.getXmlFragment(DOCUMENT_FIELD).toArray();
  const result: SectionRange[] = [];
  let start = 0;
  let id = 'preamble';
  let title = 'Introducción';
  const append = (end: number) => {
    const markdown = serializeMarkdown({ type: 'doc', content: nodes.slice(start, end) });
    result.push({ id, title, markdown, hash: hash(markdown), start, end });
  };
  nodes.forEach((node, index) => {
    if (node.type !== 'heading') return;
    if (index > start) append(index);
    start = index;
    id = sectionId(node, elements[index], index);
    title = text(node) || 'Sin título';
  });
  if (nodes.length > start || !result.length) append(nodes.length);
  return result;
}

export function createDocument(markdown = ''): Y.Doc {
  return createDocumentFromJson(parseMarkdown(markdown));
}

export function createDocumentFromJson(content: JSONContent): Y.Doc {
  const document = new Y.Doc();
  const node = documentSchema.nodeFromJSON(assignBlockIds(content));
  prosemirrorToYXmlFragment(node, document.getXmlFragment(DOCUMENT_FIELD));
  return document;
}

export function readDocument(document: Y.Doc): DocumentView {
  const json = jsonDocument(document);
  return {
    markdown: serializeMarkdown(json),
    // Include identities and attributes, so a stale operation cannot target a different section.
    revision: hash(JSON.stringify(json)),
    sections: sectionRanges(document, json).map(({ start: _start, end: _end, ...section }) => section),
  };
}

/** Read-only block projection used by authenticated persistence and decorations. */
export function getDocumentBlocks(document: Y.Doc): DocumentBlock[] {
  const json = jsonDocument(document);
  const elements = document.getXmlFragment(DOCUMENT_FIELD).toArray();
  // An uninitialized CRDT has no real block to attribute yet.
  if (!elements.length) return [];
  return (json.content ?? []).map((node, index) => ({
    id: getDocumentBlockId(node, elements[index])!,
    crdtId: getDocumentBlockId({}, elements[index])!,
    type: node.type!,
    markdown: serializeMarkdown({ type: 'doc', content: [node] }),
    hash: hash(JSON.stringify(blockContentJson(node))),
    index,
  }));
}

export function reconcileDocument(document: Y.Doc, expectedRevision: string, content: JSONContent, preserveSnapshotIds = false): void {
  if (readDocument(document).revision !== expectedRevision) throw new DocumentConflictError();
  const json = assignBlockIds(content);
  if (!preserveSnapshotIds) json.content = reconcileBlockIds(jsonDocument(document).content ?? [], json.content ?? [], getDocumentBlockIds(document));
  const node = documentSchema.nodeFromJSON(json);
  document.transact(() => {
    // y-prosemirror diffs the tree instead of replacing the Y.Doc or unrelated roots.
    prosemirrorToYXmlFragment(node, document.getXmlFragment(DOCUMENT_FIELD));
  }, 'markdown-edit');
}

export function editDocument(document: Y.Doc, expectedRevision: string, markdown: string, format?: SkillFormat | null, filename?: string): void {
  if (format === 'binary') throw new InvalidMarkdownError('Usa update_skill_file para reemplazar el recurso.');
  reconcileDocument(document, expectedRevision, format ? decodeSkillText(markdown, format, filename) : parseMarkdown(markdown));
}

/**
 * Atomically replace only the requested top-level section; all other CRDT nodes survive.
 * The replacement may contain further headings: that is how sections are added.
 */
export function editSection(document: Y.Doc, id: string, expectedHash: string, markdown: string, format?: SkillFormat | null, filename?: string): void {
  const range = sectionRanges(document).find(section => section.id === id);
  if (!range || range.hash !== expectedHash) throw new DocumentConflictError('La sección cambió o fue eliminada. Léela de nuevo.');
  if (format === 'binary') throw new InvalidMarkdownError('Usa update_skill_file para reemplazar el recurso.');
  const json = assignBlockIds(format ? decodeSkillText(markdown, format, id === 'preamble' ? filename : undefined) : parseMarkdown(markdown));
  if (id !== 'preamble') {
    if (json.content?.[0]?.type !== 'heading') {
      throw new InvalidMarkdownError('La sustitución de una sección debe incluir su encabezado Markdown.');
    }
    json.content[0].attrs = { ...json.content[0].attrs, sectionId: id };
  }
  const current = jsonDocument(document);
  const nodes = current.content ?? [];
  json.content = reconcileBlockIds(nodes.slice(range.start, range.end), json.content ?? [], getDocumentBlockIds(document).slice(range.start, range.end));
  // A replacement may add sections (several headings). Reconciliation hands the
  // old identity to a heading that was kept unchanged, so the id follows that
  // heading (an entry inserted above it is a new section); every other heading
  // gets an identity that is unique in the whole document.
  const headings = json.content.filter(node => node.type === 'heading');
  const taken = new Set([...nodes.slice(0, range.start), ...nodes.slice(range.end)].map(node => node.type === 'heading' ? node.attrs?.sectionId as unknown : undefined));
  const keeper = headings.slice(1).find(node => node.attrs?.sectionId === id) ?? headings[0];
  if (keeper) taken.add(keeper.attrs?.sectionId);
  for (const heading of headings) {
    if (heading === keeper) continue;
    const own: unknown = heading.attrs?.sectionId;
    if (typeof own !== 'string' || !own || taken.has(own)) heading.attrs = { ...heading.attrs, sectionId: crypto.randomUUID() };
    taken.add(heading.attrs?.sectionId);
  }
  const patched = {
    ...current,
    content: [...nodes.slice(0, range.start), ...(json.content ?? []), ...nodes.slice(range.end)],
  };
  const node = documentSchema.nodeFromJSON(patched);
  document.transact(() => {
    // The binding diffs matching nodes/text, keeping untouched CRDT identities and
    // allowing later offline inserts to merge into retained text nodes.
    prosemirrorToYXmlFragment(node, document.getXmlFragment(DOCUMENT_FIELD));
  }, 'section-edit');
}

function findDatabaseElement(document: Y.Doc, blockId: string) {
  const fragment = document.getXmlFragment(DOCUMENT_FIELD);
  const element = fragment.toArray().find(node => node instanceof Y.XmlElement && node.nodeName === 'databaseBlock' && getDocumentBlockId({ attrs: node.getAttributes() }, node) === blockId);
  if (!(element instanceof Y.XmlElement)) throw new DocumentConflictError('La base de datos cambió o fue eliminada. Vuelve a abrir la página.');
  return element;
}

export function readDatabaseSource(document: Y.Doc, blockId: string) {
  const spec = String(findDatabaseElement(document, blockId).getAttribute('spec'));
  return { database: decodeDatabase(spec), hash: databaseHash(spec) };
}

export function readDatabases(document: Y.Doc, input: ReadDatabaseInput) {
  if (!input.blockId) {
    const databases = document.getXmlFragment(DOCUMENT_FIELD).toArray().flatMap(node => {
      if (!(node instanceof Y.XmlElement) || node.nodeName !== 'databaseBlock') return [];
      const data = decodeDatabase(node.getAttribute('spec'));
      return [{ blockId: getDocumentBlockId({ attrs: node.getAttributes() }, node), name: data.name, source: data.source }];
    });
    return { revision: readDocument(document).revision, databases };
  }
  const element = findDatabaseElement(document, input.blockId);
  const spec = String(element.getAttribute('spec'));
  const database = decodeDatabase(spec);
  const { rows, ...data } = database;
  const properties = databaseProperties(database);
  const view = input.viewId && data.views.find(v => v.id === input.viewId);
  if (input.viewId && !view) throw new InvalidMarkdownError('No se encontró la vista en esta base de datos.');
  const definition = { ...data, properties, blockId: input.blockId, hash: databaseHash(spec) };
  if (data.source === 'tasks') return { ...definition, taskTool: 'list_document_tasks' };
  const selected = view ? rowsForView(rows, view, properties) : rows;
  const end = input.offset + input.limit;
  return { ...definition, total: selected.length, rows: selected.slice(input.offset, end), nextOffset: selected.length > end ? end : null };
}

export function appendDatabase(document: Y.Doc, input: CreateDatabaseInput) {
  if (readDocument(document).revision !== input.expectedRevision) throw new DocumentConflictError();
  if (getDocumentBlockIds(document).includes(input.operationId)) throw new DocumentConflictError('El identificador de la base de datos ya existe.');
  const base = newDatabase(input.layout ?? (input.source === 'tasks' ? 'board' : 'table'), input.source);
  const block = databaseBlock({ ...base, name: input.name, link: input.link, templates: input.templates, defaultTemplate: input.defaultTemplate, properties: input.properties ?? (input.link ? [] : base.properties),
    views: input.views ?? base.views, rows: input.rows ?? [] }, input.operationId);
  const element = new Y.XmlElement('databaseBlock');
  element.setAttribute('blockId', input.operationId);
  element.setAttribute('spec', block.attrs.spec);
  const fragment = document.getXmlFragment(DOCUMENT_FIELD);
  document.transact(() => { fragment.insert(fragment.length, [element]); }, 'database-edit');
  return { blockId: input.operationId, hash: databaseHash(block.attrs.spec) };
}

/** Undo only this block, preserving the rest of the live document. */
export function restoreDatabase(document: Y.Doc, blockId: string, expectedHash: string, previous?: PageDatabase) {
  const element = findDatabaseElement(document, blockId);
  if (databaseHash(String(element.getAttribute('spec'))) !== expectedHash) throw new DocumentConflictError('La base se editó después. Revisa los cambios antes de continuar.');
  const fragment = document.getXmlFragment(DOCUMENT_FIELD);
  document.transact(() => {
    if (previous) element.setAttribute('spec', databaseBlock(previous).attrs.spec);
    else fragment.delete(fragment.toArray().indexOf(element), 1);
  }, 'database-restore');
}

export function updateDatabase(document: Y.Doc, input: UpdateDatabaseInput) {
  const element = findDatabaseElement(document, input.blockId);
  const spec = String(element.getAttribute('spec'));
  if (databaseHash(spec) !== input.expectedHash) throw new DocumentConflictError('La base de datos cambió. Vuelve a abrirla antes de guardar.');
  const next = JSON.stringify(applyDatabaseChanges(decodeDatabase(spec), input.changes));
  document.transact(() => { element.setAttribute('spec', next); }, 'database-edit');
  return { blockId: input.blockId, hash: databaseHash(next) };
}

/** True only when the durable server vector contains every locally known operation. */
export function isDurable(local: Uint8Array, durable: Uint8Array): boolean {
  const localClocks = Y.decodeStateVector(local);
  const durableClocks = Y.decodeStateVector(durable);
  for (const [client, clock] of localClocks) {
    if ((durableClocks.get(client) ?? 0) < clock) return false;
  }
  return true;
}
