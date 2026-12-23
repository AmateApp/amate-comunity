import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { appendDatabase, applyDatabaseChanges, createDocument, databaseBlock, databaseProtocol, databaseSchema, decodeDatabase, editDocument,
  getDocumentBlockIds, spreadsheetValue, tableColumns, newDatabase, parseMarkdown, readDatabases, readDocument, rowsForView, updateDatabase, validateDocument,
  type DatabaseRow } from '../src';

const rows: DatabaseRow[] = [
  { id: 'uno', title: 'Revisar $5', notes: 'Una línea\n```\n</script>', values: { points: 12, status: 'En curso' } },
  { id: 'dos', title: 'Entregar', values: { points: 2, status: 'En curso' } },
  { id: 'tres', title: 'Planificar', values: { status: 'Pendiente' } },
];
function example() {
  const db = newDatabase('table');
  db.properties.push({ id: 'status', type: 'select', name: 'Estado', options: ['Pendiente', 'En curso', 'Completada'] });
  db.properties.push({ id: 'points', type: 'number', name: 'Puntos' });
  db.rows = structuredClone(rows);
  return db;
}
describe('inline databases', () => {
  it('starts with an empty title column, keeping only required date fields and explicit sprints', () => {
    for (const layout of ['table', 'board', 'list', 'gallery', 'feed', 'dashboard'] as const) {
      expect(newDatabase(layout)).toMatchObject({ properties: [], rows: [], views: [{ layout }] });
    }
    for (const layout of ['calendar', 'timeline'] as const) {
      expect(newDatabase(layout).properties).toEqual([{ id: 'date', type: 'date', name: 'Fecha' }]);
    }
    expect(newDatabase('board', 'tasks')).toMatchObject({ name: 'Sprint', source: 'tasks', properties: [], rows: [] });
    const doc = createDocument('Directorio');
    const { blockId } = appendDatabase(doc, { name: 'Autores', source: 'records', operationId: crypto.randomUUID(), expectedRevision: readDocument(doc).revision });
    expect(readDatabases(doc, { blockId, offset: 0, limit: 10 })).toMatchObject({ properties: [], rows: [] });
    doc.destroy();
  });

  it('validates contacts, multi-select and view settings across the shared Markdown representation', () => {
    const db = newDatabase('table');
    expect(databaseProtocol(example())).toBe(5);
    db.properties = [
      { id: 'genres', name: 'Géneros', type: 'multi_select', options: ['Ficción', 'Poesía', 'Narrativa'] },
      { id: 'site', name: 'Web', type: 'url' }, { id: 'email', name: 'Contacto', type: 'email' },
      { id: 'phone', name: 'Teléfono', type: 'phone' },
    ];
    db.rows = [{ id: 'a', title: 'Antología', values: { genres: { choices: ['Ficción', 'Poesía'] }, site: 'https://example.org', email: 'autor@example.org', phone: '+52 1234' } }];
    const view = { ...db.views[0]!, filter: { property: 'genres', value: 'poesia' }, widths: { title: 242, genres: 200 }, hidden: ['genres'] };
    db.views = [view];
    expect(decodeDatabase(databaseBlock(db).attrs.spec)).toEqual(db);
    expect(databaseProtocol(db)).toBe(10);
    expect(tableColumns(db.properties, { ...view, columnOrder: ['phone', 'genres', 'site'] }).map(p => p.id)).toEqual(['phone', 'site', 'email']);
    expect(spreadsheetValue('poesía; Ficción', db.properties[0]!)).toEqual({ choices: ['Poesía', 'Ficción'] });
    expect(spreadsheetValue('Otra', db.properties[0]!)).toBeUndefined();
    expect(spreadsheetValue('ftp://invalid.example', db.properties[1]!)).toBeUndefined();
    expect(rowsForView(db.rows, view, db.properties)).toEqual(db.rows);
    expect(rowsForView(db.rows, { ...view, filter: { property: 'genres', value: 'Narrativa' } }, db.properties)).toEqual([]);
    for (const values of [{ genres: { choices: ['Ficción', 'Ficción'] } }, { genres: { choices: ['Música'] } }, { site: 'javascript:alert(1)' }, { email: 'nobody' }]) {
      expect(databaseSchema.safeParse({ ...db, rows: [{ ...db.rows[0], values }] }).success).toBe(false);
    }
    expect(databaseSchema.safeParse({ ...db, views: [{ ...view, hidden: ['title'] }] }).success).toBe(false);
    expect(applyDatabaseChanges(db, [{ op: 'remove_property', id: 'genres' }]).views[0]).toMatchObject({ hidden: [], widths: { title: 242 } });
  });

  it('preserves values, views and block identity through Markdown, snapshots and unrelated edits', () => {
    const doc = createDocument('# Proyectos\n\nAntes');
    const data = example(), id = crypto.randomUUID();
    appendDatabase(doc, { ...data, operationId: id, expectedRevision: readDocument(doc).revision });
    const view = readDocument(doc);
    expect(view.markdown).toContain('```amate-db');
    const imported = parseMarkdown(view.markdown).content!.at(-1)!;
    expect(decodeDatabase(imported.attrs?.spec)).toEqual(data);
    editDocument(doc, view.revision, view.markdown.replace('Antes', 'Después'));
    expect(getDocumentBlockIds(doc).at(-1)).toBe(id);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, Y.encodeStateAsUpdate(doc));
    validateDocument(restored);
    expect(readDatabases(restored, { blockId: id, offset: 1, limit: 1 })).toMatchObject({ rows: [rows[1]], nextOffset: 2 });
    doc.destroy(); restored.destroy();
  });

  it('rejects stale schema changes atomically while allowing changes elsewhere in the page', () => {
    const doc = createDocument('Texto original');
    const created = appendDatabase(doc, { name: 'Trabajo', source: 'records', expectedRevision: readDocument(doc).revision, operationId: crypto.randomUUID() });
    const view = readDocument(doc);
    editDocument(doc, view.revision, view.markdown.replace('Texto original', 'Texto editado'));
    const update = { blockId: created.blockId, expectedHash: created.hash, operationId: crypto.randomUUID() };
    expect(() => updateDatabase(doc, { ...update, changes: [{ op: 'rename', name: 'Perdido' }, { op: 'remove_view', id: 'table' }] })).toThrow();
    expect(readDatabases(doc, { ...update, limit: 10, offset: 0 })).toMatchObject({ hash: created.hash, name: 'Trabajo' });
    updateDatabase(doc, { ...update, changes: [{ op: 'rename', name: 'Proyectos' }] });
    expect(() => updateDatabase(doc, { ...update, changes: [{ op: 'rename', name: 'Anterior' }] })).toThrow(/cambió/);
    expect(readDocument(doc).markdown).toContain('Texto editado');
    doc.destroy();
  });

  it('uses typed filters and sort before pagination and cleans up deleted properties', () => {
    const db = example();
    db.views[0] = { ...db.views[0]!, sort: { property: 'points', direction: 'asc' }, filter: { property: 'status', value: 'En curso' } };
    expect(rowsForView(db.rows, db.views[0]!, db.properties).map(r => r.id)).toEqual(['dos', 'uno']);
    const cleaned = applyDatabaseChanges(db, [{ op: 'remove_property', id: 'points' }]);
    expect(cleaned.views[0]!.sort).toBeUndefined();
    expect(cleaned.rows[0]!.values.points).toBeUndefined();
    expect(db.rows[0]!.values.points).toBe(12);
    expect(() => databaseSchema.parse({ ...db, rows: db.rows.map(r => ({ ...r, values: { points: '12' } })) })).toThrow();
    expect(() => databaseBlock({ ...db, views: [] })).toThrow();
    expect(() => applyDatabaseChanges(newDatabase('board', 'tasks'), [{ op: 'put_row', row: rows[0]! }])).toThrow();
    expect(parseMarkdown('```amate-db\n{}\n```').content?.[0]?.type).toBe('codeBlock');
  });
});
