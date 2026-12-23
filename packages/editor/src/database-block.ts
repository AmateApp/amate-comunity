import { Node } from '@tiptap/core';
import type { DOMOutputSpec } from '@tiptap/pm/model';
import { DATABASE_LANGUAGE, cellText, databaseSchema, databaseText, type PageDatabase } from './database';

export function decodeDatabase(spec: unknown) {
  if (typeof spec !== 'string') throw new Error('La base de datos requiere una definición JSON.');
  return databaseSchema.parse(JSON.parse(spec));
}

export function databaseBlock(data: PageDatabase, blockId?: string) {
  return { type: 'databaseBlock', attrs: { spec: JSON.stringify(databaseSchema.parse(data)), ...(blockId && { blockId }) } };
}

export const DocumentDatabase = Node.create({
  name: 'databaseBlock', group: 'databaseBlock', atom: true, isolating: true, selectable: true,
  addAttributes() {
    return { spec: {
      default: null,
      parseHTML: element => element.getAttribute('data-amate-database'),
      renderHTML: attrs => ({ 'data-amate-database': attrs.spec }),
    } };
  },
  parseHTML() {
    return [{ tag: 'div[data-amate-database]', getAttrs: element => {
      try { decodeDatabase(element.getAttribute('data-amate-database')); return null; }
      catch { return false; }
    } }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const db = decodeDatabase(node.attrs.spec);
    const title: DOMOutputSpec = ['strong', db.name];
    if (db.source === 'tasks') return ['div', HTMLAttributes, title];
    const headers: DOMOutputSpec[] = ['Nombre', ...db.properties.map(p => p.name), 'Notas'].map(name => ['th', name]);
    const rows: DOMOutputSpec[] = db.rows.map(row => ['tr', ...[row.title, ...db.properties.map(p => cellText(row.values[p.id])), row.notes ?? ''].map((text): DOMOutputSpec => ['td', text])]);
    return ['div', HTMLAttributes, title, ['table', ['thead', ['tr', ...headers]], ['tbody', ...rows]]];
  },
  renderText: ({ node }) => databaseText(decodeDatabase(node.attrs.spec)),
  renderMarkdown(node) {
    const spec = decodeDatabase(node.attrs?.spec);
    return ['```' + DATABASE_LANGUAGE, JSON.stringify(spec, null, 2), '```'].join('\n');
  },
});
