import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { EditorState } from '@tiptap/pm/state';
import { ySyncPlugin, ySyncPluginKey } from 'y-prosemirror';
import { AGENT_BLOCK_LANGUAGE, assignBlockIds, createBlockIdsPlugin, createDocument, documentSchema, editDocument, parseMarkdown, readDocument, serializeMarkdown, validateDocument } from '../src';

describe('Mermaid documents', () => {
  it('preserves diagram source as a standard fenced code block through Markdown and Yjs', () => {
    const source = 'flowchart TD\n    A["Precio $5 y <texto>"] --> B{¿Listo?}\n    B -->|Sí| C[Fin]';
    const markdown = `# Proceso\n\n\`\`\`mermaid\n${source}\n\`\`\``;
    const parsed = parseMarkdown(markdown);
    expect(parsed.content?.[1]).toMatchObject({ type: 'codeBlock', attrs: { language: 'mermaid' }, content: [{ type: 'text', text: source }] });
    expect(serializeMarkdown(parsed)).toBe(markdown);

    const document = createDocument(markdown);
    const replica = new Y.Doc();
    try {
      Y.applyUpdate(replica, Y.encodeStateAsUpdate(document));
      validateDocument(replica);
      expect(readDocument(replica).markdown).toBe(markdown);
      editDocument(replica, readDocument(replica).revision, markdown.replace('C[Fin]', 'C[Publicado]'));
      Y.applyUpdate(document, Y.encodeStateAsUpdate(replica));
      expect(readDocument(document).markdown).toContain('C[Publicado]');
    } finally { document.destroy(); replica.destroy(); }
  });

  it('keeps an agent block as a standard fenced code block, editable by section', () => {
    const markdown = `\`\`\`${AGENT_BLOCK_LANGUAGE}\ntype:: decision\nsupersedes:: [[ADR 1]]\n\`\`\`\n\nTexto visible.\n\n# Contexto\n\nDetalle.`;
    const document = createDocument(markdown);
    try {
      const view = readDocument(document);
      expect(view.markdown).toBe(markdown);
      expect(view.sections[0]).toMatchObject({ id: 'preamble' });
      expect(view.sections[0]!.markdown).toContain('supersedes:: [[ADR 1]]');
    } finally { document.destroy(); }
  });

  it('keeps invalid Mermaid as editable source without rejecting an otherwise valid document', () => {
    const markdown = '```mermaid\nthis is not a diagram\n```';
    const document = createDocument(markdown);
    try { expect(readDocument(document).markdown).toBe(markdown); }
    finally { document.destroy(); }
  });

  it('keeps inserted diagrams undoable when block identity assignment appends a transaction', () => {
    const document = new Y.Doc();
    try {
      const state = EditorState.create({
        doc: documentSchema.nodeFromJSON(assignBlockIds(parseMarkdown('Antes.'))),
        plugins: [createBlockIdsPlugin(), ySyncPlugin(document.getXmlFragment('default'))],
      });
      const diagram = documentSchema.nodes.codeBlock!.create({ language: 'mermaid' }, documentSchema.text('flowchart LR\nA --> B'));
      const insertion = state.tr.insert(state.doc.content.size, diagram);
      const next = state.applyTransaction(insertion);
      expect(next.transactions.length).toBeGreaterThan(1);
      expect(next.state.doc.lastChild?.attrs.blockId).toBeTruthy();
      expect(ySyncPluginKey.getState(next.state).addToHistory).toBe(true);

      const remote = state.applyTransaction(state.tr.insert(state.doc.content.size, diagram).setMeta('addToHistory', false));
      expect(ySyncPluginKey.getState(remote.state).addToHistory).toBe(false);
    } finally { document.destroy(); }
  });
});
