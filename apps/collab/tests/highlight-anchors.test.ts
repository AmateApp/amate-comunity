import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createDocument, editDocument, editSection, highlightRuns, jsonDocument, readDocument, reconcileDocument } from '@amate/editor';
import { cloneDocument } from '../src/persistence';
import { highlightRepair, selectHighlights } from '../src/highlight-anchors';

describe('highlight anchors', () => {
  it('keeps both edges outside, follows internal insertions and shrinks after deletion', () => {
    let current = createDocument('antes palabra después');
    let marks = selectHighlights(current, { exact: 'palabra' });
    function edit(change: (type: Y.XmlText) => void) {
      const next = cloneDocument(current);
      change(highlightRuns(next)[0].type);
      marks = marks.flatMap(highlightRepair(current, next));
      current = next;
      return marks[0];
    }
    expect(edit(t => t.insert(6, 'A')).exact).toBe('palabra');
    expect(edit(t => t.insert(14, 'B')).exact).toBe('palabra');
    expect(edit(t => t.insert(0, 'C')).exact).toBe('palabra');
    expect(edit(t => t.insert(10, '---')).exact).toBe('pa---labra');
    expect(edit(t => t.delete(8, 5)).exact).toBe('labra');
    expect(edit(t => t.delete(8, 5)).status).toBe('detached');
    expect(edit(t => t.insert(0, 'labra')).status).toBe('detached');
  });

  it('addresses styled runs and multiple blocks in a single selection without changing the document', () => {
    const doc = createDocument('# Uno\n\ntexto **en negrita** y más\n\n- segundo\n- tercero');
    const original = readDocument(doc);
    const runs = highlightRuns(doc);
    const selection = selectHighlights(doc, { from: runs[1].from + 2, to: runs[3].from + 3 });
    expect(selection.map(s => s.exact)).toEqual(['xto en negrita y más', 'segundo', 'ter']);
    expect(selection.every(s => s.sectionId === original.sections[0].id)).toBe(true);
    expect(readDocument(doc)).toEqual(original);
    expect(() => selectHighlights(doc, { from: 2, to: 2 })).toThrow();
  });

  it('requires exact unique text with compatible context in a logical block', () => {
    const doc = createDocument('uno dato dos dato tres');
    expect(() => selectHighlights(doc, { exact: 'dato' })).toThrow(expect.objectContaining({ code: 'ambiguous_quote', candidates: expect.any(Array) }));
    expect(() => selectHighlights(doc, { exact: 'datos' })).toThrow();
    const [s] = selectHighlights(doc, { exact: 'dato', suffix: ' tres' });
    expect(s.prefix).toBe('uno dato dos ');
    const rebuilt = createDocument('uno dato dos dato tres');
    (rebuilt.getXmlFragment('default').get(0) as Y.XmlElement).setAttribute('blockId', s.blockId);
    expect(highlightRepair(doc, rebuilt)(s)[0].status).toBe('ambiguous');
    const different = createDocument('otro dato tres');
    (different.getXmlFragment('default').get(0) as Y.XmlElement).setAttribute('blockId', s.blockId);
    expect(highlightRepair(doc, different)(s)[0].status).toBe('detached');
  });

  it('only recovers rebuilt block IDs with a unique contextual quote in the same section', () => {
    const doc = createDocument('antes frase después');
    const [s] = selectHighlights(doc, { exact: 'frase' });
    const repair = (markdown: string) => highlightRepair(doc, createDocument(markdown))(s)[0];
    expect(repair('antes frase después').status).toBe('resolved');
    expect(repair('antes frase después\n\nantes frase después').status).toBe('ambiguous');
    expect(repair('otra frase después').status).toBe('detached');
    expect(repair('# Otra sección\n\nantes frase después').status).toBe('detached');
  });

  it('survives section changes, movement, split, join, restore and Yjs compaction', () => {
    const doc = createDocument('# A\n\nobjetivo largo\n\notra frase');
    const snapshot = jsonDocument(doc);
    let segments = selectHighlights(doc, { exact: 'jetivo lar' });
    function change(edit: (next: Y.Doc) => void) {
      const before = cloneDocument(doc);
      edit(doc);
      segments = segments.flatMap(highlightRepair(before, doc));
      expect(segments.every(s => s.status === 'resolved')).toBe(true);
      expect(segments.map(s => s.exact).join('')).toBe('jetivo lar');
    }
    const section = readDocument(doc).sections[0];
    change(d => editSection(d, section.id, section.hash, '# A\n\notra frase\n\nobjetivo largo'));
    change(d => editDocument(d, readDocument(d).revision, '# A\n\notra frase\n\nobjetivo\n\n largo'));
    change(d => editDocument(d, readDocument(d).revision, '# A\n\notra frase\n\nobjetivo largo'));
    change(d => reconcileDocument(d, readDocument(d).revision, snapshot, true));
    const reloaded = cloneDocument(doc);
    expect(segments.flatMap(highlightRepair(doc, reloaded))).toEqual(segments);
  });
});
