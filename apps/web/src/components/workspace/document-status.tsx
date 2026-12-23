import { useEffect, useState } from 'react';
import { AlertCircle, Loader2, WifiOff } from 'lucide-react';
import { useT } from '@/i18n/client';

export function SavingStatus({ state }: { state: 'saving' | 'saved' }) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (state !== 'saving') { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), 850);
    return () => window.clearTimeout(timer);
  }, [state]);
  return <span className="save-status" data-state={state} role="status" hidden={state !== 'saving' || !slow}>
    {state === 'saving' && <Loader2 size={14} className="spin" aria-hidden="true" />}
    {t(state === 'saving' ? 'Guardando…' : 'Guardado')}
  </span>;
}

export function DocumentNotice({ title, detail, offline, action, onAction }: {
  title: string; detail?: string; offline?: boolean; action?: string; onAction: () => void;
}) {
  const t = useT();
  const Icon = offline ? WifiOff : AlertCircle;
  return <div className="document-notice" data-offline={offline || undefined} role={offline ? 'status' : 'alert'}>
    <Icon size={16} aria-hidden="true" /><div><strong>{title}</strong>{detail && <span>{detail}</span>}</div>
    {action ? <button type="button" onClick={onAction}>{action}</button>
      : <a href="/offline.html" target="_blank" rel="noopener noreferrer">{t('Abrir descargas')}</a>}
  </div>;
}
