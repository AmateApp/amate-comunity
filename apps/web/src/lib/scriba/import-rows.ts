import { randomUUID } from 'node:crypto';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { databaseTarget, spreadsheetValue, type DatabaseRow } from '@amate/editor';
import type { Actor } from '../service';
import { AppError } from '../errors';
import { normalizeKey } from '../knowledge/extract';
import { loadDatabaseSource } from '../database-projection';
import { readPrivateFile } from './files';
import { unpackContent } from './file-content';
const column = z.number().int().min(1).max(128);
const mismatch = (row: number, field: string) => new AppError('file_mapping', 'Fila ' + row + ': revisa la columna «' + field + '».');

export function importRowsTool(actor: Actor, workspace: string, conversation: string, ids: Set<string>, update: ToolSet[string]) {
  return tool({
    description: 'Copy spreadsheet rows to an existing records database when the member requests an import. Use the current database schema or read_database to find the destination. Give fileId, documentId, blockId, and the 1-based titleColumn. mappings contains only other fields, each with a 1-based column and an existing propertyId. Use ignoredColumns only for columns the member explicitly asks to omit. First data offset is 1 when row 0 is a header. Imports up to 200 rows. Continue at nextOffset until null. Existing rows from this file are skipped on retry.',
    inputSchema: databaseTarget.extend({ fileId: z.uuid(), sheet: z.number().int().min(1).max(32).default(1),
      titleColumn: column, mappings: z.array(z.object({ column, propertyId: z.string().min(1).max(80) })).max(60),
      ignoredColumns: z.array(column).max(128).default([]),
      offset: z.number().int().min(0).max(10000).default(1) }),
    execute: async (input, options) => {
      if (!ids.has(input.fileId)) throw new AppError('file_missing', 'El adjunto no pertenece a esta conversación.', 404);
      const { file, bytes } = await readPrivateFile(actor, workspace, conversation, input.fileId);
      if (file.kind !== 'table') throw new AppError('file_format', 'Selecciona una hoja de cálculo.');
      const data = await unpackContent(bytes);
      const sheet = 'sheets' in data && data.sheets[input.sheet - 1];
      if (!sheet) throw new AppError('file_sheet', 'No se encontró la hoja.');
      const { database, hash, canEdit } = await loadDatabaseSource(actor, { documentId: input.documentId, blockId: input.blockId });
      if (!canEdit) throw new AppError('forbidden', 'Falta permiso para esta operación.', 403);
      if (database.source !== 'records' || database.link) throw new AppError('file_target', 'Selecciona la base de registros de origen.');
      const fields = input.mappings.flatMap(mapping => {
        const key = normalizeKey(mapping.propertyId);
        const exact = database.properties.find(p => p.id === mapping.propertyId);
        const names = database.properties.filter(p => normalizeKey(p.name) === key);
        const field = exact ?? (names.length === 1 ? names[0] : undefined);
        // The title is a built-in field, stored on the row instead of inside its values.
        if (!field && !names.length && mapping.column === input.titleColumn && ['title', 'name', 'titulo', 'nombre'].includes(key)) return [];
        if (!field || !['text', 'number', 'date', 'checkbox', 'select', 'status', 'multi_select', 'email', 'url', 'phone'].includes(field.type))
          throw new AppError('file_mapping', 'La columna de destino necesita una correspondencia válida.');
        return [{ column: mapping.column, field }];
      });
      if (new Set(fields.map(f => f.field.id)).size !== fields.length) throw new AppError('file_mapping', 'La columna de destino está repetida.');
      const mapped = new Set([input.titleColumn, ...fields.map(f => f.column), ...input.ignoredColumns]);
      const existing = new Set(database.rows.map(row => row.id));
      const changes = [];
      let skipped = 0, end = input.offset, size = 0;
      for (const cells of sheet.rows.slice(input.offset, input.offset + 200)) {
        const id = 'file_' + file.id + '_' + input.sheet + '_' + end;
        if (existing.has(id) || !cells.some(value => value != null && value !== '')) { skipped++; end++; continue; }
        if (cells.some((value, i) => value != null && value !== '' && !mapped.has(i + 1)))
          throw new AppError('file_mapping', 'Hay columnas con datos pendientes de asignar.');
        const title = String(cells[input.titleColumn - 1] ?? '').trim();
        if (!title || title.length > 160) throw mismatch(end + 1, 'Título');
        const values: DatabaseRow['values'] = {};
        for (const { column, field } of fields) {
          const value = cells[column - 1];
          if (value == null || value === '') continue;
          const parsed = spreadsheetValue(value, field);
          if (parsed === undefined) throw mismatch(end + 1, field.name);
          values[field.id] = parsed;
        }
        const row = { id, title, values };
        size += JSON.stringify(row).length;
        if (changes.length && size > 120000) break;
        changes.push({ op: 'put_row', row }); end++;
      }
      if (changes.length) {
        if (!update.execute) throw new Error('Missing database tool');
        // The regular MCP write rechecks permissions and hash and records an undoable receipt.
        await update.execute({ id: input.documentId, blockId: input.blockId, expectedHash: hash, operationId: randomUUID(), changes }, options);
      }
      return { imported: changes.length, skipped, nextOffset: end < sheet.rows.length ? end : null };
    },
  });
}
