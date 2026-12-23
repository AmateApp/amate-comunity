'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Download, Loader2, WifiOff } from 'lucide-react';
import { useT, clientLocale } from '@/i18n/client';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { offlineCollections, setOfflineAccount, changeDownloads } from '@/lib/offline/storage';
import type { OfflineAccount } from '@/lib/offline/types';
import { downloadNodes } from '@/lib/offline/policy';
import type { DocumentSummary, Workspace } from './types';

export function useOfflineDownloads(user?: { id: string; name: string }) {
  const [account, setAccount] = useState<OfflineAccount | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [downloaded, setDownloaded] = useState<Set<string>>(new Set());
  const locale = clientLocale();
  const userId = user?.id, userName = user?.name;
  const refresh = useCallback(async () => {
    const current = await offlineCollections();
    if (current.account?.userId === userId) setDownloaded(new Set(current.collections.flatMap(root => [root.id, ...root.pageIds])));
    else setDownloaded(new Set());
  }, [userId]);
  useEffect(() => {
    if (!userId || !userName) return;
    let disposed = false;
    void setOfflineAccount({ userId, name: userName, locale }).then(async value => {
      if (disposed) return;
      setAccount(value); setUnavailable(false); await refresh();
      if ('serviceWorker' in navigator && window.isSecureContext) void navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
    }).catch(() => { if (!disposed) { setAccount(null); setUnavailable(true); } });
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('amate-offline') : null;
    if (channel) channel.onmessage = () => { if (!disposed) void refresh().catch(() => {}); };
    return () => { disposed = true; channel?.close(); };
  }, [userId, userName, locale, refresh]);
  const prune = useCallback(async (workspaceId: string, nodes: DocumentSummary[]) => {
    const current = await offlineCollections();
    if (!current.account || current.account.userId !== userId || !current.collections.some(root => root.workspaceId === workspaceId)) return;
    await changeDownloads(current.account, { workspace: { id: workspaceId, readableIds: nodes.filter(node => ['admin', 'editor', 'reader'].includes(node.role ?? '')).map(node => node.id) } });
  }, [userId]);
  return { account: account?.userId === userId ? account : null, unavailable, downloaded, refresh, prune };
}

export function OfflineDownloadDialog({ account, unavailable, workspace, target, nodes, onClose, onSaved, notify }: {
  account: OfflineAccount | null; unavailable: boolean; workspace: Workspace; target: DocumentSummary; nodes: DocumentSummary[];
  onClose: () => void; onSaved: () => Promise<void>; notify: (message: string, error?: boolean) => void;
}) {
  const t = useT();
  const [images, setImages] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); }, []);
  const count = downloadNodes(nodes, target).filter(node => node.kind === 'page').length;
  async function save() {
    if (busy || !account) return;
    const active = new AbortController(); controller.current = active;
    setBusy(true); setError(''); setProgress({ done: 0, total: count });
    try {
      const { downloadForOffline } = await import('@/lib/offline/download');
      active.signal.throwIfAborted();
      const saved = await downloadForOffline({ account, workspace, target, includeImages: images, signal: active.signal, progress: (done, total) => { if (!active.signal.aborted) setProgress({ done, total }); } });
      if (active.signal.aborted) return;
      await onSaved();
      notify(saved.missingImages ? t('Descarga guardada. Algunas imágenes no están incluidas; podrás leer el texto sin conexión.') : t('Descarga lista para leer sin conexión.'));
      onClose();
    } catch (cause) { if (!active.signal.aborted) setError((cause as Error).message); }
    finally { if (!active.signal.aborted) setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open) { controller.current?.abort(); onClose(); } }} title={t('Descargar sin conexión')} description={target.title}>
    <p className="offline-download-description">{target.kind === 'folder' ? t('Se descargarán las {{count}} páginas de esta carpeta y sus subcarpetas.', { count }) : t('Se guardará una copia de lectura de esta página en este navegador.')}</p>
    <label className="offline-images-option"><input type="checkbox" checked={images} disabled={busy} onChange={event => setImages(event.target.checked)} />{t('Incluir imágenes')}</label>
    <p className="field-help">{t('El texto se comprime y las imágenes se optimizan. Las páginas compartidas entre descargas se guardan una sola vez.')}</p>
    <p className="field-help">{t('Las encontrarás en Descargas, incluso si cierras la pestaña y vuelves sin internet. Se eliminan al cerrar sesión.')}</p>
    {!account && <p className={unavailable ? 'form-error' : 'field-help'} role="status">{t(unavailable ? 'Este navegador no admite descargas sin conexión.' : 'Preparando la descarga…')}</p>}
    {busy && <p className="offline-download-progress" role="status"><Loader2 size={14} className="spin" />{progress.done ? t('Descargando {{done}} de {{total}} páginas…', progress) : t('Preparando la descarga…')}</p>}
    {error && <p className="form-error" role="alert">{t(error)}</p>}
    <div className="dialog-actions"><Button variant="ghost" onClick={() => { controller.current?.abort(); onClose(); }}>{t('Cancelar')}</Button><Button onClick={() => void save()} disabled={busy || !account}><Download size={14} />{t('Guardar en este navegador')}</Button></div>
  </Dialog>;
}

function subscribeNetwork(listener: () => void) { window.addEventListener('offline', listener); window.addEventListener('online', listener); return () => { window.removeEventListener('offline', listener); window.removeEventListener('online', listener); }; }
export function OfflineNotice() {
  const t = useT();
  const online = useSyncExternalStore(subscribeNetwork, () => navigator.onLine, () => true);
  return online ? null : <div className="offline-notice" role="status"><WifiOff size={14} /><span>{t('Sin conexión. Puedes leer tus descargas.')}</span><a href="/offline.html">{t('Abrir descargas')}</a></div>;
}
