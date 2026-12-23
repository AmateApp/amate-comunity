'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { communityUsage, accountImpact } from '@/lib/community-settings';
import { clientLocale, useT } from '@/i18n/client';
import { useUsageRevision } from '../usage/usage-refresh';
import { Button } from '../ui/button';
import { SettingsGroup, SettingsRow } from './settings-fields';
import { request } from './types';

type Usage = Awaited<ReturnType<typeof communityUsage>>;
type Impact = Awaited<ReturnType<typeof accountImpact>>;

function useReport<T>(path: string | null, revision = 0) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!path) { setData(undefined); setError(''); return; }
    const controller = new AbortController();
    void request<T>(path, { signal: controller.signal, cache: 'no-store' })
      .then(value => { if (!controller.signal.aborted) { setData(value); setError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [path, revision, refresh]);
  return { data, error, reload: () => setRefresh(n => n + 1) };
}

export function useAccountImpact(enabled: boolean) {
  return useReport<Impact>(enabled ? '/api/account-impact' : null);
}

function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return new Intl.NumberFormat(clientLocale(), { maximumFractionDigits: 2 }).format(bytes) + ' ' + units[i];
}

export function CommunityUsage({ workspace }: { workspace: string }) {
  const t = useT();
  const { data, error, reload } = useReport<Usage>('/api/workspaces/' + workspace + '/usage', useUsageRevision(workspace));
  if (error) return <p role="alert">{error} <button className="text-link" onClick={reload}>{t('Reintentar')}</button></p>;
  if (!data) return <p role="status">{t('Cargando…')}</p>;
  const current = data.spaces.find(row => row.id === workspace)!;
  const total = data.spaces.reduce((sum, row) => sum + row.bytes, 0);
  const count = new Intl.NumberFormat(clientLocale());
  return <>
    <p className="settings-section-description">{t('Uso de los espacios que administras en este servidor.')}</p>
    <SettingsGroup title={t('Almacenamiento en Amate Server')}>
      <SettingsRow label={size(total)} description={data.spaces.length === 1 ? current.name : t('Total de tus espacios administrados')}>
        <Button variant="outline" size="sm" onClick={reload}><RefreshCw size={14} />{t('Actualizar')}</Button>
      </SettingsRow>
      {data.spaces.length > 1 && data.spaces.map(space => <SettingsRow key={space.id} label={space.name}>
        <span className="settings-value">{size(space.bytes)}</span>
      </SettingsRow>)}
      <p className="settings-note">{t('Incluye texto y archivos, también los pendientes de borrado. Excluye el historial, las copias en S3 y el espacio que usa el sistema en disco.')}</p>
    </SettingsGroup>
    <SettingsGroup title={current.name}>
      <SettingsRow label={t('Páginas activas')}>{count.format(data.pages)}</SettingsRow>
      <SettingsRow label={t('Elementos en la papelera')}>{count.format(data.trash)}</SettingsRow>
      <SettingsRow label={t('Miembros del espacio')}>{count.format(data.memberSeats)}</SettingsRow>
      <SettingsRow label={t('Invitaciones pendientes')}>{count.format(data.reservedSeats)}</SettingsRow>
    </SettingsGroup>
  </>;
}
