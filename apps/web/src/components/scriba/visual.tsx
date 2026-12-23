import { memo, useState, type ReactNode } from 'react';
import { ChartNoAxesColumnIncreasing, Table2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { recordPath, viewFilterHash, type DatabaseProjection, type DatabaseView } from '@amate/editor';
import { request } from '@/components/workspace/types';
import { projectionUrl, useDatabaseWorkspace } from '../editor/databases/database-context';
import type { ScribaPresentation } from '@amate/db';
import { useT } from '@/i18n/client';

export function ScrollableTable({ children, label }: { children: ReactNode; label: string }) {
  return <div className="scriba-table-scroll" role="region" aria-label={label} tabIndex={0}><table>{children}</table></div>;
}

export const DataVisual = memo(function DataVisual({ data }: { data: ScribaPresentation }) {
  const t = useT();
  const { i18n } = useTranslation();
  const [asTable, setAsTable] = useState(false);
  const { workspace, documents, formats } = useDatabaseWorkspace();
  const [saved, setSaved] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const attempt = useState(() => crypto.randomUUID())[0];
  const source = data.source;
  async function saveView() {
    if (!source || busy) return;
    setBusy(true); setError('');
    try {
      const url = projectionUrl(source), current = await request<DatabaseProjection>(url);
      const original = current.database.views.find(v => v.id === source.viewId);
      if (source.viewId && !original) throw new Error(t('La vista de origen ya no está disponible.'));
      if (source.filterHash && source.filterHash !== viewFilterHash(original)) throw new Error(t('El filtro de origen cambió. Actualiza la gráfica antes de guardarla.'));
      const view: DatabaseView = { id: source.viewKey, name: data.title, layout: 'dashboard', groupBy: source.groupBy,
        filter: original?.filter, filters: original?.filters, measure: { operation: source.operation, field: source.field, equals: source.equals, unit: data.unit, sortByValue: true } };
      if (!current.database.views.some(v => v.id === view.id)) await request(url, { method: 'PATCH', body: JSON.stringify({ expectedHash: current.hash, operationId: attempt, changes: [{ op: 'put_view', view }] }) });
      setSaved(recordPath(workspace, source, view.id)); window.dispatchEvent(new Event('amate-database'));
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }
  const { title, layout, unit, items } = data;
  const numbers = new Intl.NumberFormat(source ? formats.locale : i18n.language, { maximumSignificantDigits: 16 });
  const valueLabel = (value: number) => numbers.format(value) + (unit ? '\u00a0' + unit : '');
  const min = Math.min(0, ...items.map(item => item.value));
  const max = Math.max(0, ...items.map(item => item.value));
  const span = max - min || 1;
  const zero = -min / span * 100;
  return <figure className="scriba-visual" aria-label={title}>
    <figcaption>{title}</figcaption>
    {layout === 'metrics' ? <dl className="scriba-metrics">{items.map(({ label, value }, index) =>
      <div key={index}><dt>{label}</dt><dd>{valueLabel(value)}</dd></div>)}</dl> : <>
      {asTable ? <ScrollableTable label={title}>
        <thead><tr><th scope="col">{t('Concepto')}</th><th scope="col">{t('Valor')}</th></tr></thead>
        <tbody>{items.map(({ label, value }, index) => <tr key={index}><th scope="row">{label}</th><td>{valueLabel(value)}</td></tr>)}</tbody>
      </ScrollableTable> : <dl className="scriba-bars">{items.map(({ label, value }, index) =>
        <div key={index} className="scriba-bar-row"><dt>{label}</dt><dd><span className="scriba-bar-value">{valueLabel(value)}</span>
          <span aria-hidden="true" className="scriba-bar-track">
            <span className="scriba-bar-zero" style={{ left: 'min(' + zero + '%, calc(100% - 1px))' }} />
            <span className="scriba-bar-fill" data-negative={value < 0 || undefined} style={{
              left: (Math.min(0, value) - min) / span * 100 + '%', width: Math.abs(value) / span * 100 + '%',
            }} />
          </span></dd>
        </div>)}</dl>}
      <button type="button" className="scriba-visual-switch" onClick={() => setAsTable(!asTable)}>
        {asTable ? <ChartNoAxesColumnIncreasing size={13} /> : <Table2 size={13} />}
        {t(asTable ? 'Ver como gráfica' : 'Ver como tabla')}
      </button>
    </>}
    {source && documents.some(d => d.id === source.documentId && (d.role === 'editor' || d.role === 'admin')) && (saved ? <a href={saved}>{t('Abrir la vista guardada')}</a> : <button className="scriba-visual-switch" type="button" disabled={busy} onClick={() => void saveView()}>{t('Guardar como vista')}</button>)}
    {error && <p role="alert">{error}</p>}
  </figure>;
});
