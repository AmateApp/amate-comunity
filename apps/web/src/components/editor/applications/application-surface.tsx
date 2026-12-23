'use client';

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useT } from '@/i18n/client';
import { usePageVisible } from '../../brand-motion/playback';

function ApplicationLoading() {
  const t = useT();
  const visible = usePageVisible();
  return <div role="status" className="application-skeleton" data-reading-control="" data-motion-paused={!visible || undefined}>
    <span className="sr-only">{t('Cargando aplicación…')}</span>
  </div>;
}

export function InlineApplicationStatus({ queued }: { queued: boolean }) {
  const t = useT();
  return queued ? <p className="application-inline-status" role="status">{t('Esta aplicación se mostrará cuando haya un cupo libre. Puedes detener otra en Más opciones.')}</p>
    : <ApplicationLoading/>;
}

// The same dialog participates in normal flow and the browser's top layer. showModal
// supplies focus containment and isolates the page without moving the iframe in the DOM.
export function ApplicationSurface({ children, expandable = true, inline = false, onEscape, label }: {
  children: (expand: ReactNode, collapse: () => void) => ReactNode; expandable?: boolean; inline?: boolean; onEscape?: () => void; label: string;
}) {
  const t = useT(), dialog = useRef<HTMLDialogElement>(null), opener = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(0);
  const collapse = () => {
    if (!dialog.current?.matches(':modal')) return;
    dialog.current.close(); dialog.current.show();
    setExpanded(false); opener.current?.focus({ preventScroll: true });
  };
  const toggle = () => {
    const element = dialog.current;
    if (!element) return;
    if (expanded) { collapse(); return; }
    setHeight(element.offsetHeight); element.close(); element.showModal(); setExpanded(true);
    opener.current?.focus({ preventScroll: true });
  };
  const escapeFrame = useEffectEvent(() => {
    if (dialog.current?.matches(':modal')) collapse(); else onEscape?.();
  });
  useEffect(() => {
    const element = dialog.current;
    element?.addEventListener('amate-application-escape', escapeFrame);
    return () => {
      element?.removeEventListener('amate-application-escape', escapeFrame);
      if (element?.matches(':modal')) element.close();
    };
  }, []);
  const name = t(expanded ? 'Volver al documento' : 'Expandir');
  return <div className="application-place" style={expanded ? { minHeight: height } : undefined}>
    <dialog open ref={dialog} className="amate-application" data-inline={inline || undefined} role={expanded ? 'dialog' : 'region'} tabIndex={-1}
      aria-label={label} onCancel={event => { event.preventDefault(); collapse(); }}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !expanded && onEscape) { event.preventDefault(); event.stopPropagation(); onEscape(); }
      }}>
      {children(expandable ? <button ref={opener} type="button" className="application-icon" aria-label={name} title={name} onClick={toggle}>
        {expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button> : null, collapse)}
    </dialog>
  </div>;
}
