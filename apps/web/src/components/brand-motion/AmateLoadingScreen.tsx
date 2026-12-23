'use client';

import { appName } from '@/lib/app-name';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useT } from '@/i18n/client';
import { AmateWordmark } from './AmateWordmark';
import { usePageVisible, useReducedMotion } from './playback';
import './amate-loading.css';

type WaitingState = 'starting' | 'reconnecting' | 'error';
export type AmateLoadingState = WaitingState | 'ready';
export type AmateLoadingScreenProps = {
  state: AmateLoadingState;
  message?: string;
  detail?: string;
  onRetry?: () => Promise<void>;
  onDismiss?: () => void;
  link?: { href: string; label: string; target?: '_blank' };
};

const messages = {
  starting: 'Preparando tu espacio…',
  reconnecting: 'Restableciendo la conexión…',
  error: 'No pudimos conectar',
};

export function AmateLoadingScreen(props: AmateLoadingScreenProps) {
  const { state } = props;
  const [displayState, setDisplayState] = useState<WaitingState | null>(state === 'ready' ? null : state);
  if (state !== 'ready' && state !== displayState) setDisplayState(state);
  const onExited = useCallback(() => setDisplayState(null), []);
  return displayState && <LoadingDialog {...props} displayState={displayState} onExited={onExited} />;
}

function LoadingDialog({ state, displayState, message, detail, onRetry, onDismiss, link, onExited }:
  AmateLoadingScreenProps & { displayState: WaitingState; onExited: () => void }) {
  const t = useT();
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returningToDocument = useRef(false);
  const retryLock = useRef(false);
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const visible = usePageVisible();
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previous = document.activeElement;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (previous instanceof HTMLElement && previous.isConnected && !previous.closest('[inert]')) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    setSlow(false);
    setRetryFailed(false);
    if (state !== 'starting' && state !== 'reconnecting') return;
    const timer = window.setTimeout(() => setSlow(true), 12000);
    return () => window.clearTimeout(timer);
  }, [state]);

  useLayoutEffect(() => {
    if (state !== 'ready') return;
    if (reduced || returningToDocument.current) { onExited(); return; }
    const dialog = dialogRef.current!;
    const animations = Array.from(dialog.querySelectorAll('.am-loading__part'), part =>
      part.animate([{ transform: getComputedStyle(part).transform }, { transform: 'translate(0, 0)' }],
        { duration: 180, easing: 'cubic-bezier(.2, 0, .2, 1)', fill: 'forwards' }));
    const fade = dialog.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = onExited;
    return () => {
      fade.onfinish = null;
      fade.cancel();
      for (const animation of animations) animation.cancel();
    };
  }, [state, reduced, onExited]);

  async function retry() {
    if (!onRetry || retryLock.current) return;
    retryLock.current = true;
    setRetrying(true);
    setRetryFailed(false);
    try { await onRetry(); }
    catch { setRetryFailed(true); }
    finally { retryLock.current = false; setRetrying(false); }
  }

  function dismiss() {
    if (!onDismiss) return;
    returningToDocument.current = true;
    onDismiss();
  }

  const description = detail ?? (retryFailed ? t('El intento no se completó. Puedes volver a intentarlo.')
    : displayState === 'error' ? t('Intenta de nuevo cuando tengas conexión.')
    : slow ? t('La conexión está tardando más de lo esperado.') : undefined);
  return <dialog ref={dialogRef} className="am-loading" data-state={displayState} data-paused={!visible}
    tabIndex={-1} aria-label={appName} aria-describedby={id}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <div className="am-loading__content">
      <svg className="am-loading__mark" viewBox="-12 -12 144 144" fill="currentColor" aria-hidden="true" focusable="false">
        <g className="am-loading__part am-loading__disc"><circle cx="38" cy="82" r="27" /></g>
        <g className="am-loading__part am-loading__ring"><path fillRule="evenodd" d="M55 38a27 27 0 1 0 54 0a27 27 0 1 0-54 0Z M63 38a19 19 0 1 0 38 0a19 19 0 1 0-38 0Z" /></g>
      </svg>
      <svg className="am-loading__wordmark" viewBox="0 0 395 114" aria-hidden="true" focusable="false">
        <AmateWordmark transform="translate(6.89362 100.08511) scale(0.06382979 -0.06382979)" />
      </svg>
      <div id={id} className="am-loading__status" role="status" aria-atomic="true">
        <p className="am-loading__message">{message ?? t(messages[displayState])}</p>
        {description && <p className="am-loading__detail">{description}</p>}
      </div>
      <div className="am-loading__actions">
        {onRetry && (displayState === 'error' || slow || retrying || retryFailed) &&
          <button type="button" className="am-loading__button" disabled={retrying} onClick={retry}>{t(retrying ? 'Reintentando…' : 'Reintentar')}</button>}
        {onDismiss && <button type="button" className="am-loading__button am-loading__button--quiet" onClick={dismiss}>{t('Volver al documento')}</button>}
        {link && <Link className="am-loading__button am-loading__button--quiet" href={link.href}
          target={link.target} rel={link.target ? 'noopener noreferrer' : undefined}>{link.label}</Link>}
      </div>
    </div>
  </dialog>;
}
