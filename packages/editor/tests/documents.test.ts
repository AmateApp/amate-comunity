import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Fragment } from '@tiptap/pm/model';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { splitBlock } from '@tiptap/pm/commands';
import { addRowAfter } from '@tiptap/pm/tables';
import {
  createDocument, readDocument, editDocument, editSection, DocumentConflictError,
  InvalidMarkdownError, parseMarkdown, serializeMarkdown, DOCUMENT_FIELD, isDurable,
  validateDocument,
  POSITION_MIGRATIONS_FIELD,
  validateDocumentJson,
  documentSchema,
  moveBlock,
  adjacentBlockPosition,
} from '../src';

function clone(document: Y.Doc): Y.Doc {
  const copy = new Y.Doc(); Y.applyUpdate(copy, Y.encodeStateAsUpdate(document)); return copy;
}

describe('Markdown document boundary', () => {
  it('keeps underline and adjacent ink colors through Yjs, Markdown and section edits', () => {
    const red = '<span style="color:#a33d36">rojo</span>';
    const blue = '<span style="color:#365e83">azul</span>';
    const doc = createDocument('## Texto\n\n<u>**Texto** ' + red + blue + '</u>\n\nC++ y C++');
    const first = readDocument(clone(doc));
    expect(first.markdown).toContain(red + blue);
    expect(first.markdown).toContain('<u>');
    expect(first.markdown).toContain('C++ y C++');
    const section = first.sections.find(item => item.title === 'Texto')!;
    editSection(doc, section.id, section.hash, section.markdown + '\n\nFinal');
    expect(readDocument(doc).markdown).toBe(first.markdown + '\n\nFinal');
    for (const emphasis of ['**', '*']) {
      const crossing = '<u>uno ' + emphasis + 'dos' + emphasis + '</u>' + emphasis + 'tres' + emphasis;
      const saved = serializeMarkdown(parseMarkdown(crossing));
      expect(serializeMarkdown(parseMarkdown(saved))).toBe(saved);
    }
    for (const html of ['<strong style="color:red">a</strong>', '<u onclick="x">a</u>', '<u><img src="x"></u>', '<span style="color:#abcdef;background:red">x</span>']) {
      expect(() => parseMarkdown(html)).toThrow(InvalidMarkdownError);
    }
    expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'x', marks: [{ type: 'textColor', attrs: { color: 'red;display:none' } }] },
    ] }] })).toThrow(InvalidMarkdownError);
  });

  it('round-trips supported GFM structures and preserves semantics', () => {
    const markdown = '# Título\n\n**Negrita**, *cursiva*, ~~tachado~~ y [enlace](https://example.com).\n\n> Una cita\n\n- Lista\n  - Anidada\n\n1. Uno\n2. Dos\n\n- [x] Hecho\n- [ ] Pendiente\n\n```typescript\nconst value = 42;\n```\n\n| Columna | Valor |\n| --- | --- |\n| A | 42 |';
    const first = serializeMarkdown(parseMarkdown(markdown));
    const second = serializeMarkdown(parseMarkdown(first));
    expect(second).toBe(first);
    expect(first).toContain('| Columna');
    expect(first).toContain('```typescript');
    expect(first).toContain('- [x]');
    expect(first).toContain('https://example.com');
    const document = createDocument(markdown);
    const recovered = clone(document);
    expect(readDocument(recovered)).toEqual(readDocument(document));
  });

  it('reports unsupported imports instead of silently dropping them', () => {
    expect(() => parseMarkdown('<script>alert(1)</script>')).toThrow(InvalidMarkdownError);
    expect(() => parseMarkdown('![imagen](data:image/png;base64,AAAA)')).toThrow(InvalidMarkdownError);
    expect(() => parseMarkdown('[malo](javascript:alert(1))')).toThrow(InvalidMarkdownError);
    expect(() => parseMarkdown('x'.repeat(2 * 1024 * 1024 + 1))).toThrow(InvalidMarkdownError);
  });

  it('keeps table editing within the one-paragraph GFM cell schema', () => {
    const paragraph = documentSchema.nodes.paragraph!.create();
    for (const type of ['tableCell', 'tableHeader']) {
      const cell = documentSchema.nodes[type]!;
      expect(cell.validContent(Fragment.from(paragraph))).toBe(true);
      expect(cell.validContent(Fragment.fromArray([paragraph, paragraph]))).toBe(false);
      expect(cell.createAndFill()!.childCount).toBe(1);
    }
    const doc = documentSchema.nodeFromJSON(parseMarkdown('| A | B |\n| --- | --- |\n| C | D |'));
    let position: number | undefined;
    doc.descendants((node, offset) => {
      if (position === undefined && node.type.name === 'paragraph') position = offset + 1;
    });
    let state = EditorState.create({ schema: documentSchema, doc, selection: TextSelection.create(doc, position!) });
    let splitDispatched = false;
    expect(splitBlock(state, () => { splitDispatched = true; })).toBe(false);
    expect(splitDispatched).toBe(false);
    state = state.apply(state.tr.insertText('Texto '));
    expect(addRowAfter(state, transaction => { state = state.apply(transaction); })).toBe(true);
    expect(state.doc.child(0).childCount).toBe(3);
    expect(() => state.doc.check()).not.toThrow();
    expect(() => validateDocumentJson(state.doc.toJSON())).not.toThrow();
  });

  it('round-trips table hard breaks through the safe inline Markdown tokenizer', () => {
    const doc = documentSchema.nodeFromJSON(parseMarkdown('| A | B |\n| --- | --- |\n| C | D |'));
    let position: number | undefined;
    doc.descendants((node, offset) => {
      if (position === undefined && node.type.name === 'paragraph') position = offset + 2;
    });
    const state = EditorState.create({ schema: documentSchema, doc, selection: TextSelection.create(doc, position!) });
    const changed = state.apply(state.tr.replaceSelectionWith(documentSchema.nodes.hardBreak!.create()).insertText('Segunda línea'));
    const exported = serializeMarkdown(changed.doc.toJSON());
    expect(exported).toContain('<br>');
    expect(serializeMarkdown(parseMarkdown(exported))).toBe(exported);
    expect(readDocument(createDocument(exported)).markdown).toBe(exported);
    for (const tag of ['<br>', '<br/>', '<BR>', '<BR />']) {
      const parsed = parseMarkdown(`| Uno${tag}Dos |\n| --- |\n| Tres |`);
      expect(JSON.stringify(parsed)).toContain('"type":"hardBreak"');
      expect(() => validateDocumentJson(parsed)).not.toThrow();
    }
    const literal = parseMarkdown('| `<br>` |\n| --- |\n| Texto |');
    expect(JSON.stringify(literal)).not.toContain('"type":"hardBreak"');
  });

  it('continues to reject arbitrary HTML around allowed table line breaks', () => {
    for (const html of ['<br class="x">', '<BR onclick="alert(1)">', '</br>', '<script>alert(1)</script>', '<img src="x">', '<br><img src="x">']) {
      expect(() => parseMarkdown(`| Antes${html}Después |\n| --- |\n| Texto |`)).toThrow(InvalidMarkdownError);
    }
    // Malformed angle-bracket text that Marked does not recognize as HTML stays
    // literal text and is escaped on export; it never becomes a hardBreak node.
    const literal = parseMarkdown('| <br /onerror=x> |\n| --- |\n| Texto |');
    expect(JSON.stringify(literal)).not.toContain('"type":"hardBreak"');
    expect(serializeMarkdown(literal)).toContain('&lt;br /onerror=x&gt;');
  });

  it('keeps sentences that start with short words or abbreviations as paragraphs', () => {
    for (const markdown of ['No. Se guardan en tu navegador.', 'Sr. López llegó.', 'A. Pérez firmó.', 'Mi. Nota', 'i. Introducción', 'IV. Capítulo']) {
      expect(parseMarkdown(markdown).content?.map(node => node.type)).toEqual(['paragraph']);
      expect(serializeMarkdown(parseMarkdown(markdown))).toBe(markdown);
    }
    expect(serializeMarkdown(parseMarkdown('1. Uno\n\nNo. Dos'))).toBe('1. Uno\n\nNo. Dos');
  });

  it('parses CommonMark numeric ordered lists, including nesting and custom starts', () => {
    for (const markdown of ['3. Tres\n4. Cuatro', '1. Uno\n   1. Anidado\n   2. Otro\n2. Dos', '1. Uno\n   - viñeta\n2. Dos', '- a\n  1. x\n  2. y']) {
      const first = serializeMarkdown(parseMarkdown(markdown));
      expect(first).toBe(markdown);
      expect(serializeMarkdown(parseMarkdown(first))).toBe(first);
    }
    expect(serializeMarkdown(parseMarkdown('1) Uno\n2) Dos'))).toBe('1. Uno\n2. Dos');
  });

  it('keeps inline marks inside ordered list items instead of escaping them', () => {
    for (const markdown of ['1. Pulsa **tres puntos**.\n2. Marca *Visualizar*.', '3. `código` y [enlace](https://example.com)\n4. Dos', '1. Párrafo\n\n   Segundo **p**\n2. Dos']) {
      expect(serializeMarkdown(parseMarkdown(markdown))).toBe(markdown);
    }
    const item = parseMarkdown('1. Pulsa **tres puntos**').content?.[0]?.content?.[0]?.content?.[0]?.content;
    expect(item).toEqual([{ type: 'text', text: 'Pulsa ' }, { type: 'text', text: 'tres puntos', marks: [{ type: 'bold' }] }]);
  });

  it('exports lettered and roman lists numerically so they stay lists when imported again', () => {
    const json = { type: 'doc', content: [{ type: 'orderedList', attrs: { type: 'a', start: 2 }, content: [
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Segundo' }] }] },
      { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Tercero' }] }] },
    ] }] };
    const markdown = serializeMarkdown(json);
    expect(markdown).toBe('2. Segundo\n3. Tercero');
    expect(parseMarkdown(markdown).content?.[0]?.type).toBe('orderedList');
  });

  it('supports empty documents, preambles and repeated heading titles with distinct identities', () => {
    expect(readDocument(createDocument('')).sections[0]?.id).toBe('preamble');
    const document = createDocument('Introducción\n\n# Igual\n\nUno\n\n# Igual\n\nDos');
    const sections = readDocument(document).sections;
    expect(sections).toHaveLength(3);
    expect(sections[0]?.id).toBe('preamble');
    expect(new Set(sections.map(section => section.id)).size).toBe(3);
    editSection(document, sections[0]!.id, sections[0]!.hash, 'Nueva introducción');
    expect(readDocument(document).sections[1]?.id).toBe(sections[1]?.id);
  });
});

describe('adding sections through a section edit', () => {
  const source = '- type:: changelog\n\n## Ayer\n\n- Cambio antiguo.\n\n## Antes\n\nTexto.';
  const ids = (document: ReturnType<typeof createDocument>) => readDocument(document).sections.map(section => [section.title, section.id]);

  it('inserts an entry above a kept section, which keeps its identity', () => {
    const document = createDocument(source);
    const [, yesterday, before] = readDocument(document).sections;
    editSection(document, yesterday!.id, yesterday!.hash, `## Hoy\n\n- Cambio nuevo.\n\n${yesterday!.markdown}`);
    const sections = readDocument(document).sections;
    expect(sections.map(section => section.title)).toEqual(['Introducción', 'Hoy', 'Ayer', 'Antes']);
    expect(sections[2]).toMatchObject({ id: yesterday!.id, hash: yesterday!.hash });
    expect(sections[3]!.id).toBe(before!.id);
    expect(new Set(sections.map(section => section.id)).size).toBe(4);
    expect(() => validateDocument(document)).not.toThrow();
    expect(readDocument(clone(document))).toEqual(readDocument(document));
  });
  it('appends sections after the edited one and after the preamble', () => {
    const document = createDocument(source);
    const [preamble, yesterday] = readDocument(document).sections;
    editSection(document, yesterday!.id, yesterday!.hash, '## Ayer\n\n- Cambio revisado.\n\n### Detalle\n\nMás.\n\n## Otra\n\nFin.');
    expect(ids(document).map(([title]) => title)).toEqual(['Introducción', 'Ayer', 'Detalle', 'Otra', 'Antes']);
    expect(ids(document)[1]![1]).toBe(yesterday!.id);
    editSection(document, 'preamble', preamble!.hash, `${preamble!.markdown}\n\n## Primera\n\nArriba.`);
    expect(ids(document).map(([title]) => title)).toEqual(['Introducción', 'Primera', 'Ayer', 'Detalle', 'Otra', 'Antes']);
    expect(new Set(ids(document).map(([, id]) => id)).size).toBe(6);
    expect(() => validateDocument(document)).not.toThrow();
  });
  it('keeps identities unique when the same heading is repeated', () => {
    const document = createDocument(source);
    const yesterday = readDocument(document).sections[1]!;
    editSection(document, yesterday.id, yesterday.hash, `${yesterday.markdown}\n\n${yesterday.markdown}\n\n## Antes\n\nDuplicado.`);
    const sections = readDocument(document).sections;
    expect(sections.map(section => section.title)).toEqual(['Introducción', 'Ayer', 'Ayer', 'Antes', 'Antes']);
    expect(new Set(sections.map(section => section.id)).size).toBe(5);
    expect(sections.filter(section => section.id === yesterday.id)).toHaveLength(1);
    expect(() => validateDocument(document)).not.toThrow();
  });
});

describe('image blocks and block ordering', () => {
  const source = '/api/documents/12345678-1234-1234-1234-123456789abc/images/12345678-1234-1234-1234-123456789def.png';

  it('preserves managed and external HTTPS images across Markdown, Yjs and section edits', () => {
    const markdown = `# Referencias\n\n![Un esquema](${source})\n\n![Una foto](https://example.com/photo.jpg "Referencia")\n\nTexto final.`;
    const json = parseMarkdown(markdown);
    expect(json.content?.filter(node => node.type === 'image')).toHaveLength(2);
    const serialized = serializeMarkdown(json);
    expect(serializeMarkdown(parseMarkdown(serialized))).toBe(serialized);
    expect(serialized).toContain(source);
    const document = createDocument(markdown);
    expect(readDocument(clone(document))).toEqual(readDocument(document));
    const section = readDocument(document).sections[0]!;
    editSection(document, section.id, section.hash, serialized.replace('Texto final.', 'Texto revisado.'));
    expect(readDocument(document).markdown).toContain(source);
    expect(readDocument(document).markdown).toContain('Texto revisado.');
    expect(() => validateDocument(document)).not.toThrow();
  });

  it('rejects executable protocols, arbitrary local paths, inline payloads and unknown image attributes', () => {
    for (const src of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'file:///etc/passwd', '//example.com/image.png', '/api/auth/sign-out', 'https://user:pass@example.com/image.png', 'https://example.com/\\evil']) {
      expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'image', attrs: { src } }] }), src).toThrow(InvalidMarkdownError);
    }
    expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'image', attrs: { src: source, onerror: 'alert(1)' } }] })).toThrow(InvalidMarkdownError);
    expect(() => parseMarkdown('<img src="https://example.com/photo.jpg">')).toThrow(InvalidMarkdownError);
  });

  it('escapes image descriptions and titles instead of introducing Markdown structure', () => {
    const json = { type: 'doc', content: [{ type: 'image', attrs: { src: source, alt: 'Diseño [versión] ![otro](https://example.com)', title: 'Una "referencia"' } }] };
    const exported = serializeMarkdown(json);
    const restored = parseMarkdown(exported);
    expect(restored.content).toHaveLength(1);
    expect(restored.content?.[0]?.attrs).toMatchObject(json.content[0]!.attrs);
  });

  it('accepts resized images in the document and exports them as plain Markdown', () => {
    const json = { type: 'doc', content: [{ type: 'image', attrs: { src: source, alt: 'Plano', width: 320, height: 180 } }] };
    expect(() => validateDocumentJson(json)).not.toThrow();
    expect(serializeMarkdown(json)).toBe(`![Plano](${source})`);
    expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'image', attrs: { src: source, width: 320.5 } }] })).toThrow(InvalidMarkdownError);
  });

  it('turns inline Markdown images into independent blocks without losing surrounding text', () => {
    const inline = parseMarkdown(`Antes ![Esquema](${source}) después.`);
    expect(inline.content?.map(node => node.type)).toEqual(['paragraph', 'image', 'paragraph']);
    expect(inline.content?.[0]?.content?.[0]?.text).toBe('Antes ');
    expect(inline.content?.[2]?.content?.[0]?.text).toBe(' después.');
    const exported = serializeMarkdown(inline);
    expect(serializeMarkdown(parseMarkdown(exported))).toBe(exported);
    expect(() => parseMarkdown(`- ![Esquema](${source})`)).toThrow(InvalidMarkdownError);
    expect(() => parseMarkdown(`| Foto |\n| --- |\n| ![Esquema](${source}) |`)).toThrow(InvalidMarkdownError);
    expect(() => parseMarkdown(`# ![Esquema](${source})`)).toThrow(InvalidMarkdownError);
  });

  it('moves entire blocks with their content and section identities and can undo the transaction', () => {
    const json = parseMarkdown(`# Primera\n\nPárrafo.\n\n- [ ] Tarea\n\n![Esquema](${source})\n\n| Columna |\n| --- |\n| Valor |`);
    let state = EditorState.create({ schema: documentSchema, doc: documentSchema.nodeFromJSON(json) });
    const original = state.doc;
    const first = state.doc.firstChild!;
    let transaction: import('@tiptap/pm/state').Transaction | undefined;
    expect(moveBlock(0, state.doc.content.size)(state, tr => { transaction = tr; state = state.apply(tr); })).toBe(true);
    expect(state.doc.lastChild?.toJSON()).toEqual(first.toJSON());
    expect(state.doc.firstChild?.type.name).toBe('paragraph');
    expect(() => validateDocumentJson(state.doc.toJSON())).not.toThrow();
    expect(serializeMarkdown(state.doc.toJSON())).toContain(source);
    let reverted = state.doc;
    for (const step of [...transaction!.steps].reverse()) {
      const index = transaction!.steps.indexOf(step);
      reverted = step.invert(transaction!.docs[index]!).apply(reverted).doc!;
    }
    expect(reverted.eq(original)).toBe(true);
  });

  it('requires top-level boundaries and handles the first and last block', () => {
    const state = EditorState.create({ schema: documentSchema, doc: documentSchema.nodeFromJSON(parseMarkdown('Uno\n\nDos\n\nTres')) });
    const firstSize = state.doc.firstChild!.nodeSize;
    const lastPos = state.doc.content.size - state.doc.lastChild!.nodeSize;
    expect(adjacentBlockPosition(state.doc, 0, -1)).toBe(null);
    expect(adjacentBlockPosition(state.doc, lastPos, 1)).toBe(null);
    expect(adjacentBlockPosition(state.doc, firstSize, -1)).toBe(0);
    expect(moveBlock(1, state.doc.content.size)(state)).toBe(false);
    expect(moveBlock(0, 1)(state)).toBe(false);
    expect(moveBlock(0, firstSize)(state)).toBe(false);
    expect(moveBlock(-1, 0)(state)).toBe(false);
  });
});

describe('conflict-aware edits over Yjs', () => {
  it('edits independent sections from the same read without overwriting the other section', () => {
    const document = createDocument('# Primera\n\nTexto A\n\n## Segunda\n\nTexto B');
    const before = readDocument(document);
    const untouchedNode = document.getXmlFragment(DOCUMENT_FIELD).get(2);
    editSection(document, before.sections[0]!.id, before.sections[0]!.hash, '# Primera\n\nTexto A actualizado');
    expect(document.getXmlFragment(DOCUMENT_FIELD).get(2)).toBe(untouchedNode);
    editSection(document, before.sections[1]!.id, before.sections[1]!.hash, '## Segunda\n\nTexto B actualizado');
    const after = readDocument(document);
    expect(after.markdown).toContain('Texto A actualizado');
    expect(after.markdown).toContain('Texto B actualizado');
    expect(after.sections.map(section => section.id)).toEqual(before.sections.map(section => section.id));
  });

  it('rejects stale section and full-document edits before changing anything', () => {
    const document = createDocument('# Primera\n\nOriginal');
    const before = readDocument(document);
    editSection(document, before.sections[0]!.id, before.sections[0]!.hash, '# Primera\n\nNuevo');
    const saved = Y.encodeStateAsUpdate(document);
    expect(() => editSection(document, before.sections[0]!.id, before.sections[0]!.hash, '# Primera\n\nDesactualizado')).toThrow(DocumentConflictError);
    expect(() => editDocument(document, before.revision, 'Desactualizado')).toThrow(DocumentConflictError);
    expect(Y.encodeStateAsUpdate(document)).toEqual(saved);
    expect(() => editSection(document, 'deleted', before.sections[0]!.hash, '# Otra')).toThrow(DocumentConflictError);
  });

  it('converges when peers edit different sections concurrently and recover from updates', () => {
    const document = createDocument('# A\n\nOriginal A\n\n# B\n\nOriginal B');
    const first = clone(document); const second = clone(document);
    const initial = readDocument(document);
    const firstVector = Y.encodeStateVector(first); const secondVector = Y.encodeStateVector(second);
    editSection(first, initial.sections[0]!.id, initial.sections[0]!.hash, '# A\n\nPrimero');
    editSection(second, initial.sections[1]!.id, initial.sections[1]!.hash, '# B\n\nSegundo');
    const firstUpdate = Y.encodeStateAsUpdate(first, firstVector);
    const secondUpdate = Y.encodeStateAsUpdate(second, secondVector);
    Y.applyUpdate(first, secondUpdate); Y.applyUpdate(second, firstUpdate);
    expect(readDocument(first)).toEqual(readDocument(second));
    expect(readDocument(first).markdown).toContain('Primero');
    expect(readDocument(first).markdown).toContain('Segundo');
    Y.applyUpdate(document, secondUpdate); Y.applyUpdate(document, firstUpdate);
    Y.applyUpdate(document, firstUpdate); // replay is idempotent after a lost acknowledgement
    expect(readDocument(document)).toEqual(readDocument(first));
  });

  it('keeps retained heading IDs during a full Markdown update', () => {
    const document = createDocument('# Título\n\nOriginal');
    const before = readDocument(document);
    editDocument(document, before.revision, '# Título\n\nRevisado');
    expect(readDocument(document).sections[0]?.id).toBe(before.sections[0]?.id);
  });

  it('merges an offline text insertion with a section edit by retaining existing CRDT text', () => {
    const owner = createDocument('# A\n\nAlpha Beta');
    const offline = clone(owner);
    const before = readDocument(owner);
    const vector = Y.encodeStateVector(offline);
    const paragraph = offline.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement;
    const text = paragraph.get(0) as Y.XmlText;
    text.insert(0, 'User ');
    editSection(owner, before.sections[0]!.id, before.sections[0]!.hash, '# A\n\nAlpha Beta Gamma');
    Y.applyUpdate(owner, Y.encodeStateAsUpdate(offline, vector));
    expect(readDocument(owner).markdown).toContain('User Alpha Beta Gamma');
  });

  it('requires both durable clocks and a matching content revision for delete-only operations', () => {
    const document = createDocument('# A\n\nOriginal');
    const stale = readDocument(document);
    const durableVector = Y.encodeStateVector(document);
    const paragraph = document.getXmlFragment(DOCUMENT_FIELD).get(1) as Y.XmlElement;
    const content = paragraph.get(0) as Y.XmlText;
    content.delete(0, content.length);
    expect(isDurable(Y.encodeStateVector(document), durableVector)).toBe(true);
    expect(readDocument(document).revision).not.toBe(stale.revision);
  });

  it('rejects unsupported CRDT roots and malformed nodes without mutating them during reads', () => {
    const document = createDocument('# Válido');
    document.getMap('other').set('payload', 'not allowed');
    expect(() => validateDocument(document)).toThrow('estructuras no permitidas');
    const malformed = new Y.Doc();
    malformed.getXmlFragment(DOCUMENT_FIELD).insert(0, [new Y.XmlElement('unsupported')]);
    const before = Y.encodeStateAsUpdate(malformed);
    expect(() => readDocument(malformed)).toThrow();
    expect(Y.encodeStateAsUpdate(malformed)).toEqual(before);
  });

  it('accepts and recovers the exact Tiptap position migration map without exposing it as Markdown', () => {
    const document = createDocument('# Posiciones\n\nContenido');
    const before = readDocument(document);
    // Shape emitted by @tiptap/y-tiptap 3.0.10 writePositionMigration.
    document.getMap(POSITION_MIGRATIONS_FIELD).set('7:4', {
      version: 1, client: 7, clock: 4, seen: [[7, 4], [8, 10]], transfers: [
        { source: { client: 8, clock: 2, length: 1 }, target: { client: 7, clock: 1, type: { client: 7, clock: 0 } } },
        { source: { client: 8, clock: 2, length: 1, boundary: 'start' }, target: { client: 7, clock: 1, type: null, tname: 'default', assoc: 0, boundary: 'start' } },
        { source: { client: 8, clock: 3, length: 2, boundary: 'end' }, target: null },
      ],
    });
    expect(() => validateDocument(document)).not.toThrow();
    const recovered = clone(document);
    expect(() => validateDocument(recovered)).not.toThrow();
    expect(readDocument(recovered)).toEqual(before);
    expect(recovered.getMap(POSITION_MIGRATIONS_FIELD).size).toBe(1);
  });

  it('rejects lookalike metadata roots, malformed migration records and oversized hidden payloads', () => {
    for (const name of ['__tiptap_position_migrations:default', '__tiptap_position_migrations:root:other']) {
      const document = createDocument('Texto'); document.getMap(name).set('x', 'payload');
      expect(() => validateDocument(document)).toThrow('estructuras no permitidas');
    }
    const malformed = createDocument('Texto');
    malformed.getMap(POSITION_MIGRATIONS_FIELD).set('1:2', { version: 1, client: 1, clock: 2, seen: [], transfers: [], payload: 'hidden' });
    expect(() => validateDocument(malformed)).toThrow('metadatos');
    const sequence = createDocument('Texto');
    sequence.getArray(POSITION_MIGRATIONS_FIELD).push(['hidden']);
    expect(() => validateDocument(clone(sequence))).toThrow('metadatos');
    const oversized = createDocument('Texto');
    oversized.getMap(POSITION_MIGRATIONS_FIELD).set('1:2', 'x'.repeat(2 * 1024 * 1024));
    expect(() => validateDocument(oversized)).toThrow('metadatos');
  });

  it('rejects hidden map payloads merged into the document root', () => {
    const document = createDocument('small');
    const injected = new Y.Doc();
    injected.getMap(DOCUMENT_FIELD).set('payload', 'x'.repeat(2_500_000));
    Y.applyUpdate(document, Y.encodeStateAsUpdate(injected));
    expect(() => validateDocument(document)).toThrow('raíz');
    expect(() => readDocument(document)).toThrow('raíz');
  });

  it('rejects unknown node or mark attributes before schema projection can discard them', () => {
    const document = createDocument('small');
    const paragraph = document.getXmlFragment(DOCUMENT_FIELD).get(0) as Y.XmlElement;
    paragraph.setAttribute('payload', 'x'.repeat(2_500_000));
    expect(() => validateDocument(document)).toThrow('atributo payload');
    expect(() => readDocument(document)).toThrow('atributo payload');
    const linked = createDocument('[enlace](https://example.com)');
    const linkedParagraph = linked.getXmlFragment(DOCUMENT_FIELD).get(0) as Y.XmlElement;
    const linkedText = linkedParagraph.get(0) as Y.XmlText;
    linkedText.format(0, linkedText.length, { link: { href: 'https://example.com', payload: 'hidden' } });
    expect(() => validateDocument(linked)).toThrow('atributo payload');
  });

  it('rejects hidden XmlText attributes, text embeds and unsupported nested CRDT types', () => {
    const textAttributes = createDocument('small');
    const paragraph = textAttributes.getXmlFragment(DOCUMENT_FIELD).get(0) as Y.XmlElement;
    const text = paragraph.get(0) as Y.XmlText;
    text.setAttribute('payload', 'x'.repeat(2_500_000));
    expect(() => validateDocument(textAttributes)).toThrow('texto');
    expect(() => readDocument(textAttributes)).toThrow('texto');
    const embedded = createDocument('small');
    ((embedded.getXmlFragment(DOCUMENT_FIELD).get(0) as Y.XmlElement).get(0) as Y.XmlText).insertEmbed(0, { payload: 'hidden' });
    expect(() => validateDocument(embedded)).toThrow('incrustados');
    for (const hidden of [new Y.Map(), new Y.Array(), new Y.XmlFragment(), new Y.XmlHook('hidden')]) {
      const document = createDocument('small');
      (document.getXmlFragment(DOCUMENT_FIELD).get(0) as Y.XmlElement).insert(1, [hidden as unknown as Y.XmlElement]);
      expect(() => validateDocument(document)).toThrow('estructura XML');
      const recovered = clone(document);
      expect(() => validateDocument(recovered)).toThrow('estructura XML');
    }
  });

  it('validates permitted attribute types and sizes without blocking ordinary GFM attributes', () => {
    const valid = createDocument('0. Cero\n\n- [x] Completo\n\n```typescript\nconst value = 42;\n```\n\n| L | C | R |\n| :--- | :---: | ---: |\n| x | y | z |');
    expect(() => validateDocument(valid)).not.toThrow();
    for (const attrs of [{ level: '1' }, { level: 7 }, { sectionId: { hidden: 'payload' } }]) {
      expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'heading', attrs, content: [{ type: 'text', text: 'Título' }] }] })).toThrow(InvalidMarkdownError);
    }
    expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'codeBlock', attrs: { language: 'x'.repeat(101) } }] })).toThrow(InvalidMarkdownError);
    expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'https://example.com', title: 'x'.repeat(2049) } }] }] }] })).toThrow(InvalidMarkdownError);
  });

  it('rejects control characters and invisible separators disguising executable link protocols', () => {
    const documentWithLink = (href: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'enlace', marks: [{ type: 'link', attrs: { href } }] }] }] });
    for (const href of ['java\nscript:alert(1)', 'java\tscript:alert(1)', '\u0000javascript:alert(1)', 'java\u200Bscript:alert(1)', '\uFEFFjavascript:alert(1)', 'https://example.com/\u007F']) {
      expect(() => validateDocumentJson(documentWithLink(href))).toThrow(InvalidMarkdownError);
    }
    for (const href of ['https://example.com/path', 'http://example.com', 'mailto:ana@example.com', '../notes.md#tema', '/documentos/日本語', '#sección']) {
      expect(() => validateDocumentJson(documentWithLink(href))).not.toThrow();
    }
  });
});
