'use client';

import { useRef, useState, type FormEvent } from 'react';
import { spreadsheetValue, tableColumns, type DatabaseChange, type DatabaseProperty, type DatabaseRow, type DatabaseView, type PageDatabase } from '@amate/editor';
import { useT } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useDatabaseWrite } from './database-mutation';

type ImportDraft = { db: PageDatabase; view: DatabaseView; hash: string; text: string };
type Preview = { columns: string[]; rows: string[][]; changes: DatabaseChange[] };

export function ImportTable({ draft, documentId, blockId, close }: {
  draft: ImportDraft; documentId: string; blockId: string; close: () => void;
}) {
  const t = useT(), write = useDatabaseWrite(documentId, blockId), file = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(draft.text), [header, setHeader] = useState(!draft.text);
  const [separator, setSeparator] = useState(draft.text ? '\t' : ',');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [preview, setPreview] = useState<Preview>();
  const { db, view } = draft;
  const existing = tableColumns(db.properties, view);
  const labels = [view.titleLabel ?? t('Nombre'), ...existing.map(field => field.name)];
  const limit = t('Importa hasta 400 filas y 60 propiedades por vez.');
  async function review() {
    const source = file.current?.files?.[0];
    if ((source?.size ?? text.length) > 1_000_000) throw new Error(limit);
    const input = source ? await source.text() : text;
    const { parse } = await import('csv-parse/browser/esm/sync');
    let matrix: string[][];
    try {
      matrix = parse(input, { delimiter: separator, bom: true, skip_empty_lines: true, to: 402, max_record_size: 64_000 });
    } catch { throw new Error(t('Revisa el separador y el número de columnas de cada fila.')); }
    const first = matrix[0];
    if (header) matrix.shift();
    if (!first || !matrix.length) throw new Error(t('No hay filas para importar.'));
    if (matrix.length > 400 || first.length > 61 || db.rows.length + matrix.length > 5000) throw new Error(limit);
    const changes: DatabaseChange[] = [], fields = [...existing];
    if (!db.properties.length && !db.rows.length) {
      for (let i = 1; i < first.length; i++) {
        const name = header ? first[i]!.trim() : '';
        if (name.length > 160) throw new Error(t('Revisa los encabezados de la tabla.'));
        const property: DatabaseProperty = { id: crypto.randomUUID(), name: name || t('Propiedad {{n}}', { n: i }), type: 'text' };
        fields.push(property); changes.push({ op: 'put_property', property });
      }
      const titleLabel = header && first[0]?.trim();
      if (titleLabel && titleLabel.length > 160) throw new Error(t('Revisa los encabezados de la tabla.'));
      if (titleLabel) changes.push({ op: 'put_view', view: { ...view, titleLabel } });
    }
    if (first.length > fields.length + 1) throw new Error(t('Hay más columnas que propiedades visibles.'));
    const columns = [header && !db.rows.length && !db.properties.length && first[0]?.trim() || labels[0]!, ...fields.map(p => p.name)].slice(0, first.length);
    matrix.forEach((cells, index) => {
      const title = cells[0]?.trim(), values: DatabaseRow['values'] = {};
      const mismatch = (name: string) => new Error(t('Revisa «{{name}}» en la fila {{n}}.', { name, n: index + (header ? 2 : 1) }));
      if (!title || title.length > 160) throw mismatch(columns[0]!);
      for (let i = 1; i < cells.length; i++) {
        const cell = cells[i]!, field = fields[i - 1]!;
        if (cell === '') continue;
        const value = spreadsheetValue(cell, field);
        if (value === undefined) throw mismatch(field.name);
        values[field.id] = value;
      }
      changes.push({ op: 'put_row', row: { id: crypto.randomUUID(), title, values } });
    });
    setPreview({ columns, rows: matrix, changes });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(''); setBusy(true);
    try {
      if (preview) { await write(draft.hash, preview.changes); close(); }
      else await review();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <Dialog open title={t('Importar datos')} className="database-dialog" onOpenChange={open => { if (!open && !busy) close(); }}>
    <form onSubmit={submit} className="db-form">
      <fieldset disabled={busy} hidden={!!preview}>
        <label className="db-field">{t('Archivo CSV o TSV')}
          <input className="input" type="file" accept=".csv,.tsv,text/csv,text/tab-separated-values" ref={file} onChange={e => {
            const name = e.target.files?.[0]?.name;
            if (name) { setText(''); setSeparator(/\.tsv$/i.test(name) ? '\t' : ','); }
          }} />
        </label>
        <label className="db-field">{t('Pegar desde una hoja de cálculo')}
          <textarea className="input" rows={4} value={text} onChange={e => {
            if (file.current) file.current.value = '';
            const value = e.target.value;
            if (value.includes('\t')) setSeparator('\t');
            setText(value);
          }} />
        </label>
        <label className="db-field">{t('Separador')}<select className="input" value={separator} onChange={e => setSeparator(e.target.value)}>
          <option value=",">{t('Coma')}</option><option value=";">{t('Punto y coma')}</option><option value={'\t'}>{t('Tabulación')}</option>
        </select></label>
        <label className="db-check"><input type="checkbox" checked={header} onChange={e => setHeader(e.target.checked)} />{t('La primera fila contiene encabezados')}</label>
        <p>{existing.length ? t('Usa el orden de las columnas visibles.') + ' ' + labels.join(' · ') : t('La primera columna contiene los nombres de las páginas.')}</p>
      </fieldset>
      {preview && <>
        <p>{t('Se añadirán {{n}} filas.', { n: preview.rows.length })}</p>
        <div className="db-import-preview"><table><thead><tr>{preview.columns.map((label, i) => <th key={i}>{label}</th>)}</tr></thead>
          <tbody>{preview.rows.slice(0, 5).map((cells, i) => <tr key={i}>{cells.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
        </table></div>
      </>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions">
        <Button variant="ghost" disabled={busy} onClick={() => { if (preview) { setPreview(undefined); setError(''); } else close(); }}>{t(preview ? 'Volver' : 'Cancelar')}</Button>
        <Button type="submit" disabled={busy}>{t(preview ? 'Importar' : 'Revisar datos')}</Button>
      </div>
    </form>
  </Dialog>;
}
