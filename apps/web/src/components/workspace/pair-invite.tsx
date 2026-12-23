'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { QrCode } from 'lucide-react';
import { useT } from '@/i18n/client';
import { useCommunity } from '../community';
import { useVisibleRefresh } from '../comments/use-visible-refresh';
import { Button } from '../ui/button';
import { CopyShareLink } from './share-controls';
import { request } from './types';

type Status = { active: false } | { active: true; nonce: string; expiresAt: string; url?: string; pin?: string };

export function PairInvite({ resource }: { resource: string }) {
  const t = useT();
  const community = useCommunity();
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const element = useRef<HTMLElement>(null);
  const generation = useRef(0);
  const endpoint = resource + '/pair';
  const refresh = useCallback(async () => {
    const revision = ++generation.current;
    try {
      const next = await request<Status>(endpoint);
      if (revision === generation.current) {
        setStatus(prev => prev?.active && next.active && prev.nonce === next.nonce ? prev : next);
      }
    } catch (cause) {
      if (revision === generation.current) { setStatus(undefined); setError((cause as Error).message); }
    }
  }, [endpoint]);
  useEffect(() => { void refresh(); }, [refresh]);
  useVisibleRefresh(element, refresh, !busy);
  useEffect(() => {
    if (!status?.active) return;
    const timer = setTimeout(() => { setStatus({ active: false }); setShowPin(false); }, Math.max(0, Date.parse(status.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [status]);
  async function change() {
    ++generation.current;
    setBusy(true); setError(''); setShowPin(false);
    try {
      setStatus(await request<Status>(endpoint, status?.active
        ? { method: 'DELETE', body: JSON.stringify({ nonce: status.nonce }) }
        : { method: 'POST', body: '{}' }));
    } catch (cause) { setError((cause as Error).message); await refresh(); }
    finally { setBusy(false); }
  }
  return <section ref={element} className="space-y-3 border-t border-border p-4 text-sm">
    <h3 className="flex items-center gap-2 font-medium"><QrCode size={17} />{t('Invitar por enlace o QR')}</h3>
    <p>{t('Un solo uso, 15 minutos y acceso de lector al espacio. Para elegir otro rol, invita por correo.')}</p>
    {community?.provider === 'local' &&
      <p className="text-muted-foreground">{t('Este enlace solo funciona en este equipo. Para otros dispositivos, activa Amate Connect antes de crearlo.')}</p>}
    {status?.active && <>
      <p>{t('Vence a las {{time}}.', { time: new Date(status.expiresAt).toLocaleTimeString() })}</p>
      {status.url ? <>
        <p>{t('Comparte el PIN en persona o por otro canal. Al cerrar esta vista se ocultan el enlace y el PIN.')}</p>
        <div className="flex flex-wrap items-center justify-center gap-4">
          {showPin ? <strong className="font-mono text-2xl tracking-widest">{status.pin}</strong>
            : <QRCodeSVG value={status.url} size={172} marginSize={4} title={t('Código QR de invitación')} />}
          <div className="grid gap-2">
            <CopyShareLink url={status.url} />
            <Button variant="outline" size="sm" onClick={() => setShowPin(!showPin)}>{t(showPin ? 'Mostrar QR' : 'Mostrar PIN')}</Button>
          </div>
        </div>
      </> : <p>{t('Hay una invitación activa. Si perdiste el enlace o el PIN, revócala y crea otra.')}</p>}
    </>}
    {status && <Button variant={status.active ? 'ghost' : 'outline'} size="sm" disabled={busy} onClick={change}>
      {t(status.active ? 'Revocar invitación por enlace' : 'Crear enlace y QR')}
    </Button>}
    {error && <p className="form-error" role="alert">{error} <button onClick={() => { setError(''); void refresh(); }}>{t('Reintentar')}</button></p>}
  </section>;
}
