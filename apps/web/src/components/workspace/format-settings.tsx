'use client';

import { useState, type FormEvent } from 'react';
import { formatNumber, type WorkspaceFormats } from '@amate/editor';
import { useT } from '@/i18n/client';
import { Button } from '../ui/button';
import { useDatabaseWorkspace } from '../editor/databases/database-context';
import { request } from './types';
import { SettingsGroup, SettingsRow } from './settings-fields';

export function FormatSettings({ editable }: { editable: boolean }) {
  const t = useT();
  const { workspace, formats, formatsReady, formatsError } = useDatabaseWorkspace();
  const [status, setStatus] = useState('');
  if (!formatsReady) return formatsError
    ? <div role="alert">{formatsError} <Button variant="outline" onClick={() => window.dispatchEvent(new Event('amate-formats'))}>{t('Reintentar')}</Button></div>
    : <p role="status">{t('Cargando…')}</p>;
  return <FormatsForm key={workspace + JSON.stringify(formats)} workspace={workspace} formats={formats} editable={editable} status={status} report={setStatus} />;
}

function FormatsForm({ workspace, formats, editable, status, report }: {
  workspace: string; formats: WorkspaceFormats; editable: boolean; status: string; report: (message: string) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(formats);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [now] = useState(() => new Date());
  const [zones] = useState(() => ['UTC', ...Intl.supportedValuesOf('timeZone')]);

  function change(patch: Partial<WorkspaceFormats>) {
    setDraft({ ...draft, ...patch });
    setError('');
    report('');
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !editable) return;
    setBusy(true);
    setError('');
    report('');
    try {
      await request('/api/workspaces/' + workspace + '/formats', { method: 'PATCH', body: JSON.stringify(draft) });
      report(t('Cambios guardados'));
      window.dispatchEvent(new Event('amate-formats'));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const dateExample = preview(() => new Intl.DateTimeFormat(draft.locale, {
    dateStyle: 'long', timeStyle: 'short', timeZone: draft.timeZone,
  }).format(now));
  const numberExample = preview(() => formatNumber(1234.56, { format: 'currency' }, draft));

  return <>
    {!editable && <p className="settings-section-description">{t('Solo los administradores pueden cambiar los formatos del espacio.')}</p>}
    <form onSubmit={save}>
      <SettingsGroup title={t('Configuración regional')}>
        <fieldset disabled={!editable || busy} aria-label={t('Configuración regional')}>
          <SettingsRow label={t('Idioma de fechas y números')} description={t('Código de idioma y región, por ejemplo es-MX.')} htmlFor="format-locale">
            <input id="format-locale" className="input" required value={draft.locale} placeholder="es-MX" maxLength={48}
              aria-describedby="format-locale-help" onChange={e => change({ locale: e.target.value })} />
          </SettingsRow>
          <SettingsRow label={t('Zona horaria')} description={t('Se usa para calcular los días en los calendarios del espacio.')} htmlFor="format-timezone">
            <input id="format-timezone" className="input" required list="db-zones" value={draft.timeZone} maxLength={80}
              aria-describedby="format-timezone-help" onChange={e => change({ timeZone: e.target.value })} />
            <datalist id="db-zones">{zones.map(zone => <option key={zone}>{zone}</option>)}</datalist>
          </SettingsRow>
          <SettingsRow label={t('Inicio de semana')} description={t('Primer día de la semana en los calendarios.')} htmlFor="format-week">
            <select id="format-week" className="input" value={draft.weekStart} aria-describedby="format-week-help"
              onChange={e => change({ weekStart: e.target.value === '0' ? 0 : 1 })}>
              <option value="1">{t('Lunes')}</option><option value="0">{t('Domingo')}</option>
            </select>
          </SettingsRow>
          <SettingsRow label={t('Moneda del espacio')} description={t('Código de tres letras para los campos de moneda.')} htmlFor="format-currency">
            <input id="format-currency" className="input" maxLength={3} pattern="[A-Z]{3}" value={draft.currency ?? ''} placeholder="MXN"
              aria-describedby="format-currency-help" onChange={e => change({ currency: e.target.value.toUpperCase() || undefined })} />
          </SettingsRow>
        </fieldset>
      </SettingsGroup>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="settings-save">
        <span role="status">{status}</span>
        {editable && <Button type="submit" size="sm" disabled={busy || JSON.stringify(draft) === JSON.stringify(formats)}>{t(busy ? 'Guardando…' : 'Guardar cambios')}</Button>}
      </div>
    </form>
    <SettingsGroup title={t('Vista previa')}>
      <SettingsRow label={t('Fecha y hora')}><span className="settings-value">{dateExample}</span></SettingsRow>
      <SettingsRow label={t(draft.currency ? 'Importe' : 'Número')}><span className="settings-value">{numberExample}</span></SettingsRow>
    </SettingsGroup>
  </>;
}

// Intl rejects partial locale, currency and time zone codes while an input is being edited.
function preview(format: () => string) {
  try { return format(); }
  catch (error) { if (error instanceof RangeError) return '—'; throw error; }
}
