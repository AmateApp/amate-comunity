'use client';
import { useEffect, useState } from 'react';
import { useT } from '@/i18n/client';
import { request } from '../workspace/types';
import { AgentModelPicker } from '../agents/model-picker';
import { Button } from '../ui/button';
import type { ModelRate } from '../usage/settings-types';
import './scriba.css';

type Settings = { model: string; currency: string; models: ModelRate[] };
export function ScribaSettings({ workspace, notify, onSaved }: { workspace: string; notify: (s: string) => void; onSaved: (model: string) => void }) {
  const t = useT();
  const url = '/api/workspaces/' + workspace + '/scriba';
  const [settings, setSettings] = useState<Settings>();
  const [model, setModel] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    setError('');
    void request<Settings>(url + '?settings=1', { signal: ac.signal })
      .then((row) => {
        if (!ac.signal.aborted) {
          setSettings(row);
          setModel(row.model);
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(e.message);
      });
    return () => ac.abort();
  }, [url, reload]);
  async function save() {
    if (!settings) return;
    setSaving(true);
    setError('');
    try {
      await request(url, { method: 'PATCH', body: JSON.stringify({ model }) });
      setSettings({ ...settings, model });
      onSaved(model);
      notify(t('Modelo de Ambar guardado.'));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="scriba-settings" aria-label={t('Modelo predeterminado del espacio')}>
      <p>{t('Este modelo se usa cuando un miembro elige la configuración del espacio.')}</p>
      <fieldset disabled={saving}>
        <AgentModelPicker
          model={model}
          rates={settings?.models ?? []}
          currency={settings?.currency ?? 'USD'}
          modelError={settings ? '' : error}
          onModels={() => setReload((r) => r + 1)}
          onChange={setModel}
        />
      </fieldset>
      {settings && error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <Button disabled={saving || !settings || model === settings.model} onClick={() => void save()}>
        {t('Guardar modelo')}
      </Button>
    </section>
  );
}
