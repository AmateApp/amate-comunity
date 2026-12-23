"use client";


import { useT, clientT as t } from "@/i18n/client";
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Folder, Loader2, RotateCcw, Search, Trash2 } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { dateLabel, operationId, request } from './types';

const TrashPreview = dynamic(() => import('./trash-preview'), { ssr: false, loading: () => <p>{t("Cargando vista previa…")}</p> });

type TrashItem = { id: string; title: string; kind: 'page' | 'folder'; revision: number; deletedAt: string; expiresAt: string; location: string };
export function TrashDialog({ workspaceId, workspaceName, onClose, onRestore, notify }: {
  workspaceId: string; workspaceName: string; onClose: () => void; onRestore: (ids: string[]) => Promise<void>; notify: (message: string, error?: boolean) => void;
}) {
  const t = useT();
  const refreshGeneration = useRef(0);
  const [items, setItems] = useState<TrashItem[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<TrashItem | null>(null);
  const [confirm, setConfirm] = useState<TrashItem | null>(null);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const generation = ++refreshGeneration.current;
    const result = await request<TrashItem[]>(`/api/trash?workspaceId=${encodeURIComponent(workspaceId)}`, { signal });
    if (!signal?.aborted && generation === refreshGeneration.current) setItems(result);
  }, [workspaceId]);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch(cause => { if (!controller.signal.aborted) setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    const timer = window.setInterval(() => { void refresh(controller.signal).catch(() => undefined); }, 15000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [refresh]);
  async function mutate(item: TrashItem, purge: boolean) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const result = await request<{ movedToRoot: boolean; ids: string[] }>(`/api/documents/${item.id}/${purge ? 'purge' : 'recover'}`, { method: 'POST', body: JSON.stringify({ expectedRevision: item.revision, operationId: operationId() }) });
      setConfirm(null);
      await refresh();
      await onRestore(result.ids);
      notify(purge ? t("Elemento eliminado definitivamente.") : result.movedToRoot ? t("Restaurado en la raíz del espacio: la ubicación original no está disponible.") : t("Restaurado en su ubicación original."));
    } catch (cause) { setError((cause as Error).message); void refresh().catch(() => undefined); }
    finally { setBusy(false); }
  }
  const visible = items.filter(item => (filter === 'all' || item.kind === filter) && `${item.title} ${item.location}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <Dialog open onOpenChange={value => { if (!value && !busy) onClose(); }} title={t("Papelera")} description={workspaceName} className="trash-dialog">
    <p className="trash-policy"><Trash2 size={16} />{t("Puedes restaurar páginas y carpetas durante 30 días desde su eliminación.")}</p>
    <div className="trash-tools"><label className="trash-search"><Search size={17} /><input aria-label={t("Buscar en la papelera")} placeholder={t("Buscar páginas o carpetas…")} value={query} onChange={event => setQuery(event.target.value)} /></label><Select value={filter} onValueChange={value => setFilter(value)}><SelectTrigger className="input" aria-label={t("Tipo de elemento")} ><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{t("Todos los elementos")}</SelectItem><SelectItem value="page">{t("Páginas")}</SelectItem><SelectItem value="folder">{t("Carpetas")}</SelectItem></SelectContent></Select></div>
    {error && <p className="form-error" role="alert">{t(error)} <button className="trash-retry" onClick={() => { setError(''); void refresh().catch(cause => setError(cause.message)); }}>{t("Reintentar")}</button></p>}
    <div className="trash-list" aria-busy={loading || busy}>
      {loading ? <p className="trash-empty"><Loader2 size={22} className="spin" />{t("Cargando papelera…")}</p> : visible.length ? visible.map(item => <div className="trash-row" key={item.id}>
        <span className="trash-item-icon">{item.kind === 'folder' ? <Folder size={20} /> : <FileText size={20} />}</span>
        <span className="trash-copy"><strong>{item.kind === 'page' ? <button className="trash-title" onClick={() => setPreview(item)}>{item.title}</button> : item.title}</strong><small>{item.location}</small><small>{t("Eliminado")} {dateLabel(item.deletedAt)} {t("· Disponible hasta")} {dateLabel(item.expiresAt)}</small></span>
        <div className="trash-actions"><button className="icon-button" disabled={busy} title={t("Restaurar")} aria-label={t("Restaurar {{value0}}", { value0: item.title })} onClick={() => void mutate(item, false)}><RotateCcw size={17} /></button><button className="icon-button destructive" disabled={busy} title={t("Eliminar definitivamente")} aria-label={t("Eliminar definitivamente {{value0}}", { value0: item.title })} onClick={() => setConfirm(item)}><Trash2 size={17} /></button></div>
      </div>) : <div className="trash-empty"><Trash2 size={32} strokeWidth={1.2} /><h3>{items.length ? t("No encontramos resultados") : t("La papelera está vacía")}</h3><p>{items.length ? t("Prueba con otro nombre o filtro.") : t("Las páginas y carpetas que elimines aparecerán aquí durante 30 días.")}</p></div>}
    </div>
    <p className="trash-note">{t("Restaurar una carpeta recupera lo eliminado junto con ella. Si su ubicación original ya no está disponible, vuelve a la raíz. Los elementos eliminados previamente se restauran por separado.")}</p>
    <Dialog open={Boolean(preview)} onOpenChange={value => { if (!value) setPreview(null); }} title={preview?.title || t("Vista previa")} className="trash-dialog">{preview && <TrashPreview key={preview.id} id={preview.id} />}</Dialog>
    <Dialog open={Boolean(confirm)} onOpenChange={value => { if (!value && !busy) setConfirm(null); }} title={t("¿Eliminar definitivamente?")} description={t("«{{value0}}» y su contenido eliminado en la misma operación dejarán de estar disponibles para recuperación. Esta acción no se puede deshacer.", { value0: confirm?.title || '' })}>
      <div className="dialog-actions"><Button variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>{t("Cancelar")}</Button><Button variant="danger" disabled={busy} onClick={() => { if (confirm) void mutate(confirm, true); }}>{busy ? t("Eliminando…") : t("Eliminar definitivamente")}</Button></div>
    </Dialog>
  </Dialog>;
}
