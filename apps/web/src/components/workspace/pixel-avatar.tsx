'use client';

import { useRef, useState, type PointerEvent } from 'react';
import { Check, Eraser, Undo2 } from 'lucide-react';
import { avatarImage, avatarPalette, isPixelAvatar } from '@amate/db/avatar';
import { useT } from '@/i18n/client';
import { authClient } from '@/lib/auth-client';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { SettingsRow } from './settings-fields';

const blank = '0'.repeat(256);
type Account = { name: string; image?: string | null; pixelAvatar?: string | null };

export function PixelAvatarSetting({ account, notify }: { account: Account; notify: (message: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return <SettingsRow label={t('Avatar')} description={t('Tu imagen en comentarios y menciones.')}>
    <div className="avatar-setting">
      <Avatar><AvatarImage src={avatarImage(account.pixelAvatar, account.image) ?? undefined} alt="" referrerPolicy="no-referrer" />
        <AvatarFallback>{account.name.charAt(0).toUpperCase()}</AvatarFallback></Avatar>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>{t(account.pixelAvatar ? 'Editar avatar' : 'Dibujar avatar')}</Button>
    </div>
    {open && <PixelEditor initial={account.pixelAvatar || blank} close={() => setOpen(false)} notify={notify} />}
  </SettingsRow>;
}

function PixelEditor({ initial, close, notify }: { initial: string; close: () => void; notify: (message: string) => void }) {
  const t = useT();
  const [pixels, setPixels] = useState(initial);
  const [color, setColor] = useState('1');
  const [focus, setFocus] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const last = useRef<number | null>(null);
  function remember() { setHistory(previous => [...previous.slice(-49), pixels]); }
  function paint(index: number) {
    const from = last.current ?? index;
    last.current = index;
    const x = from % 16, y = Math.floor(from / 16);
    const dx = index % 16 - x, dy = Math.floor(index / 16) - y;
    const steps = Math.max(1, Math.abs(dx), Math.abs(dy));
    setPixels(value => {
      const result = value.split('');
      for (let i = 0; i <= steps; i++) {
        result[Math.round(y + dy * i / steps) * 16 + Math.round(x + dx * i / steps)] = color;
      }
      return result.join('');
    });
  }
  function draw(event: PointerEvent<HTMLDivElement>) {
    if (busy || !event.isPrimary) return;
    const grid = event.currentTarget;
    if (event.type === 'pointerdown') {
      if (event.button !== 0) return;
      grid.setPointerCapture(event.pointerId);
      remember();
    } else if (!grid.hasPointerCapture(event.pointerId)) return;
    const rect = grid.getBoundingClientRect();
    const x = Math.floor(16 * (event.clientX - rect.left) / rect.width);
    const y = Math.floor(16 * (event.clientY - rect.top) / rect.height);
    if (x >= 0 && x < 16 && y >= 0 && y < 16) paint(y * 16 + x);
    else last.current = null;
  }
  async function save(value: string) {
    setBusy(true);
    try {
      const result = await authClient.updateUser({ pixelAvatar: value });
      if (result.error) throw new Error(result.error.message || t('No se pudo guardar el avatar.'));
      notify(t('Avatar actualizado.'));
      close();
    } catch (cause) { setError((cause as Error).message); setBusy(false); }
  }
  return <Dialog open title={t('Dibujar avatar')} className="pixel-editor" onOpenChange={value => { if (!value && !busy) close(); }}>
    <div className="pixel-grid" onPointerDown={draw} onPointerMove={draw} onLostPointerCapture={() => { last.current = null; }}>
      {Array.from(pixels, (pixel, index) => <button type="button" key={index} tabIndex={focus === index ? 0 : -1}
        aria-label={t('Fila {{row}}, columna {{column}}', { row: Math.floor(index / 16) + 1, column: index % 16 + 1 })}
        style={{ backgroundColor: avatarPalette[parseInt(pixel, 16)] }}
        onFocus={() => setFocus(index)} onKeyDown={event => {
          const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16 }[event.key];
          if (delta === undefined) return;
          event.preventDefault();
          event.currentTarget.parentElement?.querySelectorAll('button')[index + delta]?.focus();
        }} onClick={event => {
          if (event.detail || busy) return;
          remember(); paint(index); last.current = null;
        }} />)}
    </div>
    <div className="pixel-tools">
      <div className="pixel-palette">{avatarPalette.map((swatch, i) => {
        const id = i.toString(16);
        return <button type="button" key={id} aria-pressed={color === id} aria-label={i ? swatch : t('Borrar píxel')}
          style={{ backgroundColor: swatch }} onClick={() => setColor(id)}>{i === 0 && <Eraser size={15} />}</button>;
      })}</div>
      <div className="pixel-preview" aria-hidden="true">{Array.from(pixels, (pixel, i) => <span key={i} style={{ backgroundColor: avatarPalette[parseInt(pixel, 16)] }} />)}</div>
    </div>
    <div className="pixel-controls">
      <Button size="sm" variant="ghost" disabled={busy || !history.length} onClick={() => { setPixels(history.at(-1)!); setHistory(history.slice(0, -1)); }}><Undo2 size={14} />{t('Deshacer')}</Button>
      <Button size="sm" variant="ghost" disabled={busy || pixels === blank} onClick={() => { remember(); setPixels(blank); }}>{t('Limpiar')}</Button>
    </div>
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="dialog-actions">
      {initial !== blank && <Button variant="ghost" disabled={busy} onClick={() => void save('')}>{t('Quitar dibujo')}</Button>}
      <Button disabled={busy || !isPixelAvatar(pixels) || pixels === initial} onClick={() => void save(pixels)}><Check size={16} />{t('Guardar avatar')}</Button>
    </div>
  </Dialog>;
}
