'use client';

import { lazy, Suspense, useRef, useState } from 'react';
import type { NavigationLabel } from '@amate/db';
import { Check, Smile } from 'lucide-react';
import { useActiveTheme } from '@/components/theme-toggle';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useT } from '@/i18n/client';
import { labelLimit, labelLength, navigationLabelInput } from '@/lib/navigation-label';
import { brandColors, brandModes, readableText, type WorkspaceBranding } from '@/lib/workspace-branding';
import palette from '@/lib/amate-colors.json';
import { NavigationBadge } from './navigation-badge';
import type { DocumentSummary } from './types';

const NavigationEmojiPicker = lazy(() => import('./navigation-emoji-picker'));

export function NavigationLabelDialog({ target, branding, onSave, onClose, restoreFocus }: {
  target: DocumentSummary;
  branding?: WorkspaceBranding | null;
  onSave: (label: NavigationLabel | null) => Promise<void>;
  onClose: () => void;
  restoreFocus?: HTMLButtonElement | null;
}) {
  const t = useT();
  const mode = useActiveTheme();
  const brandSwatches = (theme: typeof mode) => brandColors.flatMap(key => branding?.[theme][key]?.toLowerCase() ?? []);
  const activeSwatches = brandSwatches(mode);
  const configured = activeSwatches.length ? activeSwatches : brandModes.flatMap(brandSwatches);
  const theme = palette[mode];
  const defaults = [theme.brand, theme.background, theme.surface, theme.muted, theme['border-subtle']];
  const swatches = [...new Set(configured.length ? configured : defaults.map(value => value.toLowerCase()))];
  const [text, setText] = useState(target.navigationLabel?.text ?? '');
  const [chosenColor, setColor] = useState(target.navigationLabel?.color.toLowerCase());
  const [showEmojis, setShowEmojis] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  const color = chosenColor ?? swatches[0];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const value = text.trim();
  const length = labelLength(value);
  const parsed = navigationLabelInput.safeParse({ text: value, color });

  function insertEmoji(emoji: string) {
    const start = input.current?.selectionStart ?? text.length;
    const end = input.current?.selectionEnd ?? start;
    const next = text.slice(0, start) + emoji + text.slice(end);
    if (next.length <= 256) setText(next);
    setShowEmojis(false);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  async function save(label: NavigationLabel | null) {
    setBusy(true);
    setError('');
    try { await onSave(label); onClose(); }
    catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }} title={t('Etiqueta de navegación')} description={target.title}
    onCloseAutoFocus={event => {
      if (!restoreFocus?.isConnected) return;
      event.preventDefault();
      restoreFocus.focus();
    }}
    onEscapeKeyDown={event => {
      if (!showEmojis) return;
      event.preventDefault();
      setShowEmojis(false);
      emojiButton.current?.focus();
    }}>
    <form onSubmit={event => { event.preventDefault(); if (parsed.success && !busy && !showEmojis) void save(parsed.data); }}>
      <label className="field-label" htmlFor="navigation-label-text">{t('Texto o emoji')}</label>
      <div className="label-input-row">
        <input ref={input} className="input" id="navigation-label-text" placeholder={t('Ej. GET o 🧩')} value={text} maxLength={256} aria-invalid={!!value && !parsed.success} aria-describedby="navigation-label-count" onChange={event => setText(event.target.value)} />
        <button ref={emojiButton} type="button" className="button button-outline button-default" aria-label={t('Elegir emoji')} title={t('Elegir emoji')} aria-expanded={showEmojis} aria-controls={showEmojis ? 'navigation-label-emojis' : undefined} onClick={() => setShowEmojis(open => !open)}><Smile size={18} aria-hidden="true" /></button>
        <small id="navigation-label-count">{length}/{labelLimit}</small>
      </div>
      {showEmojis && <div id="navigation-label-emojis">
        <Suspense fallback={<p role="status">{t('Cargando emojis…')}</p>}><NavigationEmojiPicker onSelect={insertEmoji} /></Suspense>
      </div>}
      <fieldset className="label-colors"><legend className="field-label">{t('Color de la etiqueta')}</legend>
        {swatches.map(swatch => <button key={swatch} type="button" aria-label={t('Usar color {{color}}', { color: swatch })} aria-pressed={color === swatch} style={{ backgroundColor: swatch, color: readableText(swatch) }} onClick={() => setColor(swatch)}>{color === swatch && <Check size={15} />}</button>)}
        <input type="color" aria-label={t('Color personalizado')} value={color} onChange={event => setColor(event.target.value)} />
      </fieldset>
      {value && <div className="label-preview"><span>{target.title}</span><NavigationBadge label={{ text: value, color }} /></div>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">{target.navigationLabel && <Button type="button" variant="ghost" disabled={busy} onClick={() => void save(null)}>{t('Quitar etiqueta')}</Button>}<Button type="submit" disabled={busy || showEmojis || !parsed.success}>{busy ? t('Guardando…') : t('Guardar etiqueta')}</Button></div>
    </form>
  </Dialog>;
}
