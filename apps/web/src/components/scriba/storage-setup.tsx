'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { Cloud, HardDrive, RefreshCw } from 'lucide-react';
import type { CompanionSetup } from '@amate/db';
import type { StorageStatus } from '@/lib/workspace-storage';
import { clientLocale, useT } from '@/i18n/client';
import { Button } from '../ui/button';
import { request } from '../workspace/types';
import { SettingsGroup, SettingsRow } from '../workspace/settings-fields';
import './setup-options.css';

const url = (id: string) => '/api/workspaces/' + id + '/storage';

type Props = {
  workspace: string;
  current?: CompanionSetup['storage'];
  welcome?: boolean;
  onCancel?: () => void;
  onSaved: (setup: CompanionSetup) => void;
};
export function StorageSetup({ workspace, current, welcome, onSaved, onCancel }: Props) {
  const t = useT();
  const previous = current?.kind === 's3' ? current : null;
  const [cloud, setCloud] = useState(Boolean(previous));
  const [bucket, setBucket] = useState(previous?.bucket ?? '');
  const [region, setRegion] = useState(previous?.region ?? 'us-east-1');
  const [changeKey, setChangeKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const needsKey = !previous || changeKey || previous.bucket !== bucket || previous.region !== region;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const storage = cloud ? { kind: 's3', bucket, region, ...(needsKey && { credentials: {
        accessKeyId: form.get('accessKeyId'), secretAccessKey: form.get('secretAccessKey'),
      } }) } : { kind: 'local' };
      const saved = await request<CompanionSetup>(url(workspace) + (welcome ? '?welcome' : ''), {
        method: 'PATCH', body: JSON.stringify(storage),
      });
      onSaved(saved);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="setup-options" onSubmit={save}>
    <fieldset disabled={busy}>
      <legend className="sr-only">{t('Almacenamiento de documentos')}</legend>
      <div className="setup-options-list">
        <label className="setup-option">
          <HardDrive size={21} />
          <span><strong>{t('En mi computadora')}</strong><small>{t('Los documentos y archivos se guardan en el equipo que ejecuta Amate Server.')}</small></span>
          <input type="radio" name="storage" value="local" checked={!cloud} onChange={() => { setCloud(false); setError(''); }} />
        </label>
        <label className="setup-option">
          <Cloud size={21} />
          <span><strong>{t('En la nube con Amazon S3')}</strong><small>{t('Sincroniza las páginas y sus archivos con un bucket privado de tu cuenta.')}</small></span>
          <input type="radio" name="storage" value="s3" checked={cloud} onChange={() => { setCloud(true); setError(''); }} />
        </label>
      </div>
      {cloud && <div className="setup-details">
        <p>{t('Amate conserva una copia local para colaborar. Las ediciones viajan de Amate a S3. El proveedor puede cobrar por almacenamiento y solicitudes.')}</p>
        <div className="setup-columns">
          <label>{t('Nombre del bucket')}<input className="input" value={bucket} required maxLength={63} placeholder="mis-documentos" spellCheck={false}
            onChange={e => setBucket(e.target.value)} /></label>
          <label>{t('Región')}<input className="input" value={region} required maxLength={40} placeholder="us-east-1" spellCheck={false}
            onChange={e => setRegion(e.target.value)} /></label>
        </div>
        {needsKey ? <>
          <label>{t('ID de clave de acceso')}<input className="input" name="accessKeyId" required minLength={8} maxLength={256} autoComplete="off" spellCheck={false} /></label>
          <label>{t('Clave de acceso secreta')}<input className="input" type="password" name="secretAccessKey" required minLength={8} maxLength={256} autoComplete="new-password" /></label>
          <p>{t('Limita la clave a la carpeta de este espacio. Amate verifica el acceso y cifra las claves en el servidor.')}</p>
          <code>amate/{workspace}/</code>
        </> : <button type="button" className="text-link" onClick={() => setChangeKey(true)}>{t('Reemplazar claves')}</button>}
      </div>}
      {previous && (!cloud || bucket !== previous.bucket || region !== previous.region) &&
        <p className="setup-note">{t('Los archivos ya sincronizados se conservarán en el bucket anterior.')}</p>}
    </fieldset>
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="setup-actions">
      {onCancel && <Button variant="outline" disabled={busy} onClick={onCancel}>{t('Cancelar')}</Button>}
      <Button type="submit" disabled={busy}>{t(busy ? 'Guardando…' : cloud && needsKey ? 'Verificar y guardar' : welcome ? 'Continuar' : 'Guardar configuración')}</Button>
    </div>
  </form>;
}

export function StorageSettings({ workspace, name }: { workspace: string; name?: string }) {
  const t = useT();
  const [data, setData] = useState<StorageStatus>();
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, refresh] = useState(0);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const ac = new AbortController();
    void request<StorageStatus>(url(workspace), { signal: ac.signal, cache: 'no-store' })
      .then(row => { if (!ac.signal.aborted) { setData(row); setError(''); } })
      .catch(e => { if (!ac.signal.aborted) setError(e.message); });
    return () => ac.abort();
  }, [workspace, reload]);
  async function sync() {
    setBusy(true);
    setError('');
    try { setData(await request<StorageStatus>(url(workspace) + '?sync', { method: 'POST', body: '{}' })); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  if (error) return <p role="alert" className="form-error">{error}{' '}
    <button className="text-link" onClick={() => { setError(''); refresh(v => v + 1); }}>{t('Reintentar')}</button>
  </p>;
  if (!data) return <p role="status">{t('Cargando…')}</p>;
  const { target, canManage, pending } = data;
  const location = target ? { kind: 's3' as const, bucket: target.bucket, region: target.region } : { kind: 'local' as const };
  const syncStatus = target?.failedAt ? t('Falló la última sincronización. Amate volverá a intentarlo.') :
    pending ? t('En espera de sincronización · {{count}}', { count: pending }) :
    target?.syncedAt ? t('Última sincronización · {{date}}', { date: new Date(target.syncedAt).toLocaleString(clientLocale()) }) : t('Sin cambios pendientes');
  return <>
    {name && <p className="settings-section-description">{t('El destino se aplica a las páginas y archivos de «{{name}}».', { name })}</p>}
    <SettingsGroup title={t('Almacenamiento de documentos')}>
      <SettingsRow label={target ? 'Amazon S3' : t('En mi computadora')}
        description={target ? target.bucket + ' · ' + target.region : t('En el equipo que ejecuta Amate Server')}>
        {canManage && !edit && <Button variant="outline" size="sm" disabled={busy} onClick={() => { setSaved(false); setEdit(true); }}>
          {t('Cambiar almacenamiento')}
        </Button>}
      </SettingsRow>
      {target && <SettingsRow label={t('Sincronización')} description={syncStatus}>
        {canManage && !edit && <Button variant="outline" size="sm" disabled={busy} onClick={sync}>
          <RefreshCw size={14} />{t(busy ? 'Sincronizando…' : 'Sincronizar ahora')}
        </Button>}
      </SettingsRow>}
      {!canManage && <p className="settings-note">{t('Solo el propietario puede cambiar el almacenamiento.')}</p>}
    </SettingsGroup>
    {saved && <p role="status" className="setup-feedback">{t('Almacenamiento actualizado.')}</p>}
    {canManage && edit && <StorageSetup workspace={workspace} current={location} onCancel={() => setEdit(false)}
      onSaved={() => { setEdit(false); setData(undefined); setSaved(true); refresh(v => v + 1); }} />}
  </>;
}
