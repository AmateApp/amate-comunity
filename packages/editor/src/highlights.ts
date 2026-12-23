import * as Y from 'yjs';
import { z } from 'zod';
import { getDocumentBlockIds } from './block-ids';
import { AGENT_BLOCK_LANGUAGE, documentSchema } from './schema';

const id = z.string().min(1).max(200);
export const highlightColor = z.string().regex(/^#[a-fA-F0-9]{6}$/);
export const authorKeys = z.array(z.string().min(1).max(2300)).max(500);
export const highlightQuote = z.strictObject({
  exact: z.string().min(1).max(16000), prefix: z.string().max(256).optional(), suffix: z.string().max(256).optional(),
  blockId: id.optional(), sectionId: id.optional(),
});
export const quoteSelector = z.union([highlightQuote, z.array(highlightQuote).min(1).max(100)]);
const selector = z.union([quoteSelector, z.strictObject({ from: z.int().positive(), to: z.int().positive() })]);
const version = z.string().min(1).max(128);
const operationId = z.uuid();
const existing = { operationId, highlightId: z.uuid(), expectedAnnotationRevision: z.int().positive() };
export const highlightCreate = z.strictObject({ operationId, expectedContentRevision: version, selector, color: highlightColor });
export const highlightUpdate = z.strictObject({ ...existing, expectedContentRevision: version.optional(), selector: selector.optional(), color: highlightColor.optional() });
export const highlightDelete = z.strictObject(existing);
// The browser can consolidate legacy copies on an explicit owner action.
// Public MCP updates and deletes still address exactly one annotation.
const duplicates = z.array(z.strictObject({ highlightId: existing.highlightId, expectedAnnotationRevision: existing.expectedAnnotationRevision })).max(100).optional();
export const highlightMutation = z.discriminatedUnion('action', [
  highlightCreate.extend({ action: z.literal('create') }), highlightUpdate.extend({ action: z.literal('update'), duplicates }),
  highlightDelete.extend({ action: z.literal('delete'), duplicates }),
]);
export type HighlightMutation = z.infer<typeof highlightMutation>;
export const highlightPage = z.strictObject({
  authorKeys: authorKeys.optional(), limit: z.int().min(1).max(100).optional(), offset: z.int().nonnegative().optional(),
  expectedAnnotationsRevision: z.int().nonnegative().optional(), expectedContentRevision: version.optional(),
  sectionIds: z.array(id).max(100).optional(),
});

export type HighlightRun = {
  type: Y.XmlText; text: string; from: number; blockId: string; sectionId: string;
};

// Inline marks are formatting runs inside Y.XmlText. Count the same UTF-16
// units and element boundaries as the binding, without touching the live tree.
export function highlightRuns(document: Y.Doc): HighlightRun[] {
  const ids = getDocumentBlockIds(document);
  const runs: HighlightRun[] = [];
  let pos = 0, sectionId = 'preamble';
  function walk(element: Y.XmlElement, blockId: string, hidden: boolean) {
    pos++;
    if (documentSchema.nodes[element.nodeName]?.isLeaf) return;
    for (const item of element.toArray()) {
      if (item instanceof Y.XmlElement) walk(item, blockId, hidden);
      if (item instanceof Y.XmlText) {
        if (!hidden && item.length) runs.push({ type: item, blockId, sectionId, from: pos,
          text: item.toDelta().map((part: { insert: string }) => part.insert).join('') });
        pos += item.length;
      }
    }
    pos++;
  }
  document.getXmlFragment('default').toArray().forEach((element, index) => {
    if (!(element instanceof Y.XmlElement)) return;
    if (element.nodeName === 'heading') sectionId = element.getAttribute('sectionId') || `node-${element._item!.id.client}-${element._item!.id.clock}`;
    walk(element, ids[index]!, element.nodeName === 'codeBlock' && element.getAttribute('language') === AGENT_BLOCK_LANGUAGE);
  });
  return runs;
}

export function relativeTextPosition(type: Y.XmlText, index: number, assoc: 1 | -1) {
  return Array.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(type, index, assoc))).join('.');
}
export function textPosition(document: Y.Doc, encoded: string) {
  const position = Y.decodeRelativePosition(Uint8Array.from(encoded.split('.').map(Number)));
  return Y.createAbsolutePositionFromRelativePosition(position, document);
}
