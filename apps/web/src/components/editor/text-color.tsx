'use client';

import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Baseline, Check, Pipette } from 'lucide-react';
import type { Editor } from '@tiptap/react';
import palette from '@/lib/amate-colors.json';
import { useT } from '@/i18n/client';
import { useActiveTheme } from '../theme-toggle';
import { Button } from '../ui/button';

const suggestions = ['foreground', 'muted', 'success', 'info', 'error'] as const;
function themeColor(value: string, theme: keyof typeof palette) {
  const token = suggestions.find(key => [palette.light[key], palette.dark[key]].includes(value.toUpperCase()));
  return token ? palette[theme][token].toLowerCase() : value.toLowerCase();
}

function savedColors(key: string): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(data) ? data.filter(item => typeof item === 'string' && /^#[a-f0-9]{6}$/i.test(item)).slice(0, 10) : [];
  } catch { return []; }
}

export function TextColor({ editor, active, userId }: { editor: Editor; active?: string; userId: string }) {
  const t = useT();
  const mode = useActiveTheme();
  const theme = palette[mode];
  const selected = active && themeColor(active, mode);
  const storageKey = 'amate-text-colors:' + userId;
  const [recent, setRecent] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const defaults = suggestions.map(key => theme[key].toLowerCase());
  const colors = [...new Set([...defaults, ...recent])];

  function apply(color?: string) {
    if (color && !defaults.includes(themeColor(color, mode))) {
      const updated = [...new Set([color, ...recent, ...savedColors(storageKey)])].slice(0, 10);
      setRecent(updated);
      try { localStorage.setItem(storageKey, JSON.stringify(updated)); } catch { /* Keep the palette in memory. */ }
    }
    const chain = editor.chain().focus();
    if (color) chain.setMark('textColor', { color }).run();
    else chain.unsetMark('textColor').run();
    setOpen(false);
  }
  return <Popover.Root open={open} onOpenChange={value => {
    if (value) { setRecent(current => [...new Set([...savedColors(storageKey), ...current])].slice(0, 10)); setCustom(selected || theme.info); }
    setOpen(value);
  }}>
    <Popover.Trigger className="toolbar-button" type="button" title={t('Color de texto')} aria-label={t('Color de texto')}
      style={{ color: selected }}><Baseline size={16} /></Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="text-colors" align="start" sideOffset={6} collisionPadding={12}
        aria-label={t('Color de texto')} onCloseAutoFocus={event => event.preventDefault()}>
        <Button size="sm" variant="ghost" onClick={() => apply()}>{t('Color predeterminado')}</Button>
        <div className="text-swatches">{colors.map(color =>
          <button type="button" key={color} style={{ backgroundColor: color }} aria-label={color} title={color}
            aria-pressed={selected === color} onClick={() => apply(color)} />)}
        </div>
        <div className="custom-ink">
          <label><Pipette size={14} />{t('Personalizado')}
            <input type="color" value={custom} onChange={event => setCustom(event.target.value)} aria-label={t('Color personalizado')} />
          </label>
          <Button size="icon" aria-label={t('Aplicar color')} onClick={() => apply(custom.toLowerCase())}><Check size={15} /></Button>
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
