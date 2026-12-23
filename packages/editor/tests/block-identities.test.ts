import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { splitBlock, setBlockType } from '@tiptap/pm/commands';
import { history, undo } from '@tiptap/pm/history';
import { prosemirrorToYXmlFragment, yXmlFragmentToProsemirrorJSON } from 'y-prosemirror';
import * as Y from 'yjs';
import {
  createBlockIdsPlugin, createDocument, DOCUMENT_FIELD, documentSchema, editDocument, editSection,
  getDocumentBlockId, getDocumentBlockIds, getDocumentBlocks, InvalidMarkdownError,
  moveBlock, parseMarkdown, readDocument, validateDocument, validateDocumentJson,
} from '../src';

function clone(document: Y.Doc): Y.Doc {
  const result = new Y.Doc(); Y.applyUpdate(result, Y.encodeStateAsUpdate(document)); return result;
}

function legacyDocument(markdown: string): Y.Doc {
  const result = new Y.Doc();
  prosemirrorToYXmlFragment(documentSchema.nodeFromJSON(parseMarkdown(markdown)), result.getXmlFragment(DOCUMENT_FIELD));
  return result;
}

function editorState(document: Y.Doc): EditorState {
  return EditorState.create({
    doc: documentSchema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(document.getXmlFragment(DOCUMENT_FIELD))),
    plugins: [createBlockIdsPlugin(document), history()],
  });
}

function save(document: Y.Doc, state: EditorState): void {
  document.transact(() => prosemirrorToYXmlFragment(state.doc, document.getXmlFragment(DOCUMENT_FIELD)), 'test-editor');
  validateDocument(document);
}

function changed(document: Y.Doc, previous: ReturnType<typeof getDocumentBlocks>): string[] {
  const hashes = new Map(previous.map(block => [block.id, block.hash]));
  return getDocumentBlocks(document).filter(block => block.hash !== hashes.get(block.id)).map(block => block.id);
}

describe('stable top-level block identities', () => {
  it('covers every top-level structure, keeps nested content in its parent, and reads without writes', () => {
    const markdown = '# Título\n\nTexto $x^2$.\n\n> Cita\n\n- Uno\n  - Anidado\n\n1. Ordenado\n\n- [ ] Tarea\n\n```js\n42\n```\n\n---\n\n![Foto](https://example.com/image.png)\n\n| A |\n| --- |\n| B |\n\n$$\nx^2\n$$';
    const document = createDocument(markdown);
    const before = Y.encodeStateAsUpdate(document);
    const blocks = getDocumentBlocks(document);
    expect(blocks.map(block => block.type)).toEqual(['heading', 'paragraph', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'horizontalRule', 'image', 'table', 'blockMath']);
    expect(new Set(blocks.map(block => block.id)).size).toBe(blocks.length);
    expect(blocks.every(block => /^[A-Za-z0-9_-]+$/.test(block.id))).toBe(true);
    expect(getDocumentBlockIds(document)).toEqual(blocks.map(block => block.id));
    expect(blocks[3]!.markdown).toContain('Anidado');
    expect(getDocumentBlocks(clone(document))).toEqual(blocks);
    expect(Y.encodeStateAsUpdate(document)).toEqual(before);
  });

  it('derives identical legacy IDs on peers and keeps reads pure before a first browser edit', () => {
    const document = legacyDocument('Original\n\nSin cambios\n\n- Lista');
    const initial = Y.encodeStateAsUpdate(document);
    const before = getDocumentBlocks(document);
    expect(before.every(block => block.id === block.crdtId && block.id.startsWith('block-'))).toBe(true);
    expect(getDocumentBlocks(clone(document))).toEqual(before);
    expect(Y.encodeStateAsUpdate(document)).toEqual(initial);
    let state = editorState(document);
    state = state.applyTransaction(state.tr.insertText('Nuevo ', 1)).state;
    save(document, state);
    expect(getDocumentBlockIds(document)).toEqual(before.map(block => block.id));
    expect(changed(document, before)).toEqual([before[0]!.id]);
    expect((document.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement).getAttribute('blockId')).toBe(before[1]!.id);
  });

  it('normalizes legacy IDs during a Markdown no-op without fabricating edits', () => {
    const document = legacyDocument('# Título\n\nUno\n\nDos');
    const before = getDocumentBlocks(document);
    const view = readDocument(document);
    editDocument(document, view.revision, view.markdown);
    expect(getDocumentBlockIds(document)).toEqual(before.map(block => block.id));
    expect(changed(document, before)).toEqual([]);
    const normalized = readDocument(document);
    editDocument(document, normalized.revision, normalized.markdown);
    expect(readDocument(document).revision).toBe(normalized.revision);
    editDocument(document, normalized.revision, '# Título\n\nUno revisado\n\nDos');
    expect(changed(document, before)).toEqual([before[1]!.id]);
  });

  it('keeps legacy identity when moving a block and when a remote snapshot introduces IDs', () => {
    const document = legacyDocument('Primero\n\nSegundo\n\nTercero');
    const before = getDocumentBlocks(document);
    let state = editorState(document);
    expect(moveBlock(0, state.doc.content.size)(state, transaction => { state = state.applyTransaction(transaction).state; })).toBe(true);
    save(document, state);
    expect(getDocumentBlockIds(document)).toEqual([before[1]!.id, before[2]!.id, before[0]!.id]);
    expect(changed(document, before)).toEqual([]);
    expect(undo(state, transaction => { state = state.applyTransaction(transaction).state; })).toBe(true);
    save(document, state);
    expect(getDocumentBlockIds(document)).toEqual(before.map(block => block.id));
    expect(changed(document, before)).toEqual([]);

    const remote = legacyDocument('Remoto\n\nOtro');
    const remoteIds = getDocumentBlockIds(remote);
    let receiving = editorState(document);
    const remoteNode = documentSchema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(remote.getXmlFragment(DOCUMENT_FIELD)));
    // A Yjs-origin transaction has already updated the Y.Doc before the view.
    const receivingWithRemote = EditorState.create({ doc: receiving.doc, plugins: [createBlockIdsPlugin(remote)] });
    receiving = receivingWithRemote.applyTransaction(receivingWithRemote.tr.replaceWith(0, receivingWithRemote.doc.content.size, remoteNode.content)).state;
    save(remote, receiving);
    expect(getDocumentBlockIds(remote)).toEqual(remoteIds);
  });

  it('preserves the original on a duplicate pasted before it, and gives a split a fresh ID', () => {
    const document = createDocument('Alpha Beta\n\nDespués');
    const before = getDocumentBlocks(document);
    let state = editorState(document);
    const original = state.doc.firstChild!;
    state = state.applyTransaction(state.tr.insert(0, original)).state;
    save(document, state);
    const copied = getDocumentBlocks(document);
    expect(copied[0]!.id).not.toBe(before[0]!.id);
    expect(copied[1]!.id).toBe(before[0]!.id);
    expect(copied[2]!.id).toBe(before[1]!.id);
    expect(changed(document, before)).toEqual([copied[0]!.id]);
    expect(undo(state, transaction => { state = state.applyTransaction(transaction).state; })).toBe(true);
    save(document, state);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 6)));
    expect(splitBlock(state, transaction => { state = state.applyTransaction(transaction).state; })).toBe(true);
    save(document, state);
    const split = getDocumentBlocks(document);
    expect(split[0]!.id).toBe(before[0]!.id);
    expect(split[1]!.id).not.toBe(before[0]!.id);
    expect(split[2]!.id).toBe(before[1]!.id);
    expect(new Set(split.map(block => block.id)).size).toBe(3);
    expect(undo(state, transaction => { state = state.applyTransaction(transaction).state; })).toBe(true);
    save(document, state);
    expect(getDocumentBlockIds(document)).toEqual(before.map(block => block.id));
  });

  it('retains IDs through block type changes, formatting, and real Yjs recovery', () => {
    const document = createDocument('Texto\n\nSegundo');
    const before = getDocumentBlocks(document);
    let state = editorState(document);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
    expect(setBlockType(documentSchema.nodes.heading!, { level: 2 })(state, transaction => { state = state.applyTransaction(transaction).state; })).toBe(true);
    save(document, state);
    expect(getDocumentBlocks(document)[0]!.id).toBe(before[0]!.id);
    const heading = getDocumentBlocks(document);
    state = state.applyTransaction(state.tr.addMark(1, 6, documentSchema.marks.bold!.create())).state;
    save(document, state);
    expect(changed(document, heading)).toEqual([before[0]!.id]);
    expect(getDocumentBlocks(clone(document))).toEqual(getDocumentBlocks(document));
  });

  it('keeps repeated identical blocks distinct across Markdown edits and insertions', () => {
    const document = createDocument('Igual\n\nIgual\n\nFinal');
    const before = getDocumentBlocks(document);
    editDocument(document, readDocument(document).revision, 'Igual revisado\n\nIgual\n\nFinal');
    expect(getDocumentBlockIds(document)).toEqual(before.map(block => block.id));
    expect(changed(document, before)).toEqual([before[0]!.id]);
    editDocument(document, readDocument(document).revision, 'Igual revisado\n\nIgual\n\nIgual\n\nFinal');
    const after = getDocumentBlocks(document);
    expect(after[0]!.id).toBe(before[0]!.id);
    expect(after[1]!.id).toBe(before[1]!.id);
    expect(after[3]!.id).toBe(before[2]!.id);
    expect(after[2]!.id).not.toBe(before[1]!.id);
    expect(changed(document, before)).toEqual([before[0]!.id, after[2]!.id]);
  });

  it('keeps content identities during whole-document moves and concurrent independent section edits', () => {
    const document = createDocument('# A\n\nAlpha\n\n# B\n\nBeta');
    const initial = getDocumentBlocks(document);
    editDocument(document, readDocument(document).revision, '# B\n\nBeta\n\n# A\n\nAlpha');
    expect(getDocumentBlockIds(document)).toEqual([initial[2]!.id, initial[3]!.id, initial[0]!.id, initial[1]!.id]);
    expect(changed(document, initial)).toEqual([]);
    const first = clone(document);
    const second = clone(document);
    const view = readDocument(document);
    editSection(first, view.sections[0]!.id, view.sections[0]!.hash, '# B\n\nBeta actualizado');
    editSection(second, view.sections[1]!.id, view.sections[1]!.hash, '# A\n\nAlpha actualizado');
    Y.applyUpdate(first, Y.encodeStateAsUpdate(second));
    Y.applyUpdate(second, Y.encodeStateAsUpdate(first));
    expect(getDocumentBlocks(first)).toEqual(getDocumentBlocks(second));
    expect(changed(first, initial)).toEqual([initial[3]!.id, initial[1]!.id]);
  });

  it('hashes visual attributes, ignores identity metadata, and preserves unexpressible attributes on a no-op', () => {
    const document = createDocument('# Título\n\n![Foto](https://example.com/image.png)');
    const root = document.getXmlFragment(DOCUMENT_FIELD);
    const image = root.get(1) as Y.XmlElement;
    const before = getDocumentBlocks(document);
    // Y.XmlElement's typings only allow strings; the ProseMirror binding stores numeric schema attrs.
    (image as unknown as { setAttribute(key: string, value: number): void }).setAttribute('width', 480);
    (image as unknown as { setAttribute(key: string, value: number): void }).setAttribute('height', 320);
    const resized = getDocumentBlocks(document);
    expect(resized[1]!.markdown).toBe(before[1]!.markdown);
    expect(resized[1]!.hash).not.toBe(before[1]!.hash);
    (root.get(0) as Y.XmlElement).setAttribute('sectionId', 'another-section');
    image.setAttribute('blockId', 'another-block');
    const renamed = getDocumentBlocks(document);
    expect(renamed[1]!.crdtId).toBe(before[1]!.crdtId);
    expect(renamed[1]!.hash).toBe(resized[1]!.hash);
    expect(renamed[0]!.hash).toBe(before[0]!.hash);
    editDocument(document, readDocument(document).revision, readDocument(document).markdown);
    expect(getDocumentBlocks(document)).toEqual(renamed);
    expect(image.getAttribute('width')).toBe(480);
  });

  it('rejects duplicate IDs including an explicit ID colliding with a legacy fallback', () => {
    const invalid = parseMarkdown('Uno\n\nDos');
    invalid.content!.forEach(node => { node.attrs = { ...node.attrs, blockId: 'same-id' }; });
    expect(() => validateDocumentJson(invalid)).toThrow(InvalidMarkdownError);
    const document = legacyDocument('Uno\n\nDos');
    const firstId = getDocumentBlockIds(document)[0]!;
    (document.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement).setAttribute('blockId', firstId);
    expect(() => validateDocument(document)).toThrow(InvalidMarkdownError);
    expect(() => getDocumentBlocks(document)).toThrow(InvalidMarkdownError);
    expect(getDocumentBlockId({ attrs: {} })).toBe(null);
    expect(getDocumentBlockIds(new Y.Doc())).toEqual([]);
    expect(getDocumentBlocks(new Y.Doc())).toEqual([]);
  });
});
