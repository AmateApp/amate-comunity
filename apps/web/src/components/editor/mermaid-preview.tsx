"use client";

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useT } from '@/i18n/client';
import { MAX_MERMAID_LENGTH, renderMermaid } from './mermaid-renderer';

function readDarkTheme() {
  const preference = document.documentElement.dataset.theme;
  return preference === 'dark' || (preference !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function subscribeTheme(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', listener);
  return () => { observer.disconnect(); media.removeEventListener('change', listener); };
}

type RenderedDiagram = { source: string; dark: boolean; url?: string; error?: boolean };

export function MermaidPreview({ source }: { source: string }) {
  const t = useT();
  const dark = useSyncExternalStore(subscribeTheme, readDarkTheme, () => false);
  const [rendered, setRendered] = useState<RenderedDiagram | null>(null);
  const validSize = source.trim().length > 0 && source.length <= MAX_MERMAID_LENGTH;
  const current = rendered?.source === source && rendered.dark === dark ? rendered : null;

  useEffect(() => {
    if (!validSize) return;
    let disposed = false;
    let url: string | undefined;
    // Coalesce keystrokes and ignore stale results from asynchronous renders.
    const timer = setTimeout(() => {
      void renderMermaid(source, dark ? 'dark' : 'default').then(svg => {
        if (disposed) return;
        // SVGs displayed as images cannot execute scripts or affect the editor's
        // DOM/CSS. The collaborative document stores only the original code.
        url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        setRendered({ source, dark, url });
      }).catch(() => { if (!disposed) setRendered({ source, dark, error: true }); });
    }, 200);
    return () => { disposed = true; clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [source, dark, validSize]);

  const error = !source.trim() ? t('Escribe código Mermaid para ver el diagrama.')
    : !validSize ? t('El diagrama es demasiado grande para mostrar la vista previa.')
      : current?.error ? t('No se pudo mostrar el diagrama. Revisa la sintaxis Mermaid.') : null;

  return <div className="mermaid-preview" contentEditable={false} aria-busy={validSize && !current}>
    {error ? <p className="mermaid-message" role="status">{error}</p>
      : current?.url
        ? <img src={current.url} alt={t('Diagrama Mermaid')} draggable={false} />
        : <p className="mermaid-message" role="status">{t('Generando diagrama…')}</p>}
  </div>;
}
