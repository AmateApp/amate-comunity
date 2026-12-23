'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { useT } from '@/i18n/client';

export function ReadingCopyButton({ text, page = false }: { text: string | (() => string); page?: boolean }) {
  const t = useT();
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const label = page ? t('Copiar página') : t('Copiar código');
  useEffect(() => {
    if (status === 'idle') return;
    const timer = setTimeout(() => setStatus('idle'), status === 'error' ? 5000 : 2200);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text);
      setStatus('copied');
    } catch { setStatus('error'); }
  }
  const Icon = status === 'copied' ? Check : status === 'error' ? AlertCircle : Copy;
  const message = status === 'copied' ? t('Copiado') : status === 'error' ? t('No se pudo copiar. Selecciona y copia el texto manualmente.') : '';
  return <button type="button" className="reading-copy" data-reading-control="" contentEditable={false} aria-label={label} title={message || label}
    onMouseDown={event => event.preventDefault()} onClick={() => void copy()}>
    <Icon size={14} aria-hidden="true" /><span>{status === 'copied' ? t('Copiado') : status === 'error' ? t('Reintentar') : page ? label : t('Copiar')}</span>
    {/* A status has implicit polite announcements. Explicit aria-live causes modal isolation
        to mutate sibling ProseMirror blocks and discard open node views. */}
    <span className="sr-only" role="status" aria-atomic="true">{message}</span>
  </button>;
}
