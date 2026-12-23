import { Extension, type JSONContent } from '@tiptap/core';
import type { Node } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { yXmlFragmentToProsemirrorJSON } from 'y-prosemirror';
import * as Y from 'yjs';

const BLOCK_TYPES = ['paragraph', 'heading', 'blockquote', 'codeBlock', 'bulletList', 'orderedList', 'taskList', 'horizontalRule', 'image', 'table', 'blockMath', 'databaseBlock', 'applicationBlock', 'voiceNote', 'skillProperties', 'skillSource', 'skillCode', 'skillImage', 'skillBinary'];

export function isBlockId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
}

/** A legacy block's CRDT identity is identical on every peer, including offline peers. */
export function getDocumentBlockId(node: { attrs?: Record<string, unknown> }, element?: unknown): string | null {
  if (isBlockId(node.attrs?.blockId)) return node.attrs.blockId;
  const identity = (element as { _item?: { id?: { client: number; clock: number } } } | undefined)?._item?.id;
  return identity ? `block-${identity.client}-${identity.clock}` : null;
}

/** Cheap, pure projection for decorations; no Markdown parsing or writes on reads. */
export function getDocumentBlockIds(document: Y.Doc): string[] {
  return document.getXmlFragment('default').toArray().map(element => getDocumentBlockId({
    attrs: element instanceof Y.XmlElement ? element.getAttributes() : undefined,
  }, element) ?? '');
}

/** Identity attributes are metadata; every other attribute affects the visible block. */
export function blockContentJson(node: JSONContent): JSONContent {
  const attrs = node.attrs && Object.fromEntries(Object.entries(node.attrs).filter(([key]) => key !== 'blockId' && key !== 'sectionId'));
  return {
    ...node,
    ...(node.attrs ? { attrs } : {}),
    ...(node.content ? { content: node.content.map(blockContentJson) } : {}),
  };
}

export function assignBlockIds(json: JSONContent): JSONContent {
  const seen = new Set<string>();
  return {
    ...json,
    content: json.content?.map(node => {
      let id = node.attrs?.blockId;
      if (!isBlockId(id) || seen.has(id)) id = crypto.randomUUID();
      seen.add(id as string);
      return { ...node, attrs: { ...node.attrs, blockId: id } };
    }),
  };
}

interface BlockPosition { node: Node; position: number; id: string | null }

function positions(state: EditorState): BlockPosition[] {
  const result: BlockPosition[] = [];
  state.doc.forEach((node, position) => result.push({ node, position, id: getDocumentBlockId(node) }));
  return result;
}

/** Only align by index when the entire snapshot is equal; an insertion must never shift identities. */
function legacySnapshotIds(state: EditorState, document?: Y.Doc | null): string[] | null {
  if (!document) return null;
  const fragment = document.getXmlFragment('default');
  if (fragment.length !== state.doc.childCount) return null;
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  let snapshot: Node;
  try { snapshot = state.schema.nodeFromJSON(json); } catch { return null; }
  const content = (node: Node) => JSON.stringify(blockContentJson(node.toJSON() as JSONContent));
  for (let index = 0; index < snapshot.childCount; index++) {
    if (content(snapshot.child(index)) !== content(state.doc.child(index))) return null;
  }
  return getDocumentBlockIds(document);
}

function mappedPosition(position: number, transactions: readonly Transaction[]): number | null {
  let contentPosition = position + 1;
  for (const transaction of transactions) {
    const mapped = transaction.mapping.mapResult(position, 1);
    const content = transaction.mapping.mapResult(contentPosition, 1);
    if (mapped.deleted && content.deleted) return null;
    // setBlockType replaces the opening token but retains the block's content.
    position = mapped.deleted ? content.pos - 1 : mapped.pos;
    contentPosition = content.pos;
  }
  return position;
}

/** Shared by the browser and schema tests; identity assignment contains no author data. */
export function createBlockIdsPlugin(document?: Y.Doc | null): Plugin {
  return new Plugin({
    key: new PluginKey('amate-block-ids'),
    appendTransaction(transactions, oldState, newState) {
      if (!transactions.some(transaction => transaction.docChanged)) return null;
      const next = positions(newState);
      if (next.every(block => block.id) && new Set(next.map(block => block.id)).size === next.length) return null;
      const previous = positions(oldState);
      const oldLegacy = previous.some(block => !block.id) ? legacySnapshotIds(oldState, document) : null;
      const newLegacy = !oldLegacy && next.some(block => !block.id) ? legacySnapshotIds(newState, document) : null;
      previous.forEach((block, index) => { block.id ??= oldLegacy?.[index] || null; });
      const preferred = new Map<string, number>();
      const nextPositions = new Set(next.map(block => block.position));
      const previousByNode = new Map(previous.filter(block => block.id).map(block => [block.node, block]));
      for (const block of previous) {
        if (!block.id) continue;
        const mapped = mappedPosition(block.position, transactions);
        if (mapped !== null && nextPositions.has(mapped)) preferred.set(block.id, mapped);
      }
      const previousAtPosition = new Map(previous.filter(block => block.id && preferred.has(block.id)).map(block => [preferred.get(block.id!)!, block]));
      next.forEach((block, index) => {
        if (block.id) return;
        // Moves keep the immutable ProseMirror node even when its old range was deleted.
        const sameNode = previousByNode.get(block.node);
        const mappedNode = previousAtPosition.get(block.position);
        block.id = sameNode?.id ?? mappedNode?.id ?? newLegacy?.[index] ?? null;
      });
      // Undo may reinsert the pre-migration node without its new attributes.
      // Recover only a removed identity with identical content; never steal the
      // identity of a retained duplicate elsewhere in the document.
      const claimed = new Set(next.map(block => block.id));
      const removedByContent = new Map<string, BlockPosition[]>();
      for (const block of previous) {
        if (!block.id || claimed.has(block.id)) continue;
        const key = JSON.stringify(blockContentJson(block.node.toJSON() as JSONContent));
        const values = removedByContent.get(key) ?? [];
        values.push(block); removedByContent.set(key, values);
      }
      for (const block of next) {
        if (block.id) continue;
        const key = JSON.stringify(blockContentJson(block.node.toJSON() as JSONContent));
        block.id = removedByContent.get(key)?.shift()?.id ?? null;
      }
      const owners = new Map<string, number>();
      next.forEach(block => {
        if (!block.id) return;
        if (!owners.has(block.id) || preferred.get(block.id) === block.position) owners.set(block.id, block.position);
      });
      const transaction = newState.tr;
      const used = new Set<string>();
      for (const block of next) {
        let id = block.id;
        if (!id || used.has(id) || owners.get(id) !== block.position) id = crypto.randomUUID();
        used.add(id);
        if (id !== block.node.attrs.blockId) transaction.setNodeMarkup(block.position, undefined, { ...block.node.attrs, blockId: id });
      }
      // Yjs sees the final appended transaction's history flag for the whole
      // change. Preserve the user's history entry when assigning new block IDs;
      // remote changes and explicit housekeeping must still stay out of history.
      const addToHistory = transactions.some(transaction => transaction.docChanged && transaction.getMeta('addToHistory') !== false);
      return transaction.docChanged ? transaction.setMeta('addToHistory', addToHistory) : null;
    },
  });
}

export const BlockIds = Extension.create<{ document: Y.Doc | null; enabled: boolean }>({
  name: 'amateBlockIds',
  addOptions: () => ({ document: null, enabled: true }),
  addGlobalAttributes() {
    return [{
      types: BLOCK_TYPES,
      attributes: {
        blockId: {
          default: null,
          keepOnSplit: false,
          // Pasting HTML creates a new block rather than claiming its source's history.
          parseHTML: () => null,
          renderHTML: attributes => isBlockId(attributes.blockId) ? { 'data-block-id': attributes.blockId } : {},
        },
      },
    }];
  },
  addProseMirrorPlugins() { return this.options.enabled ? [createBlockIdsPlugin(this.options.document)] : []; },
});
