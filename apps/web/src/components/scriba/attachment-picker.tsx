'use client';
import { useEffect, useRef } from 'react';
import * as Select from '@radix-ui/react-select';
import { FilePlus2, ImagePlus, LoaderCircle, Plus } from 'lucide-react';
import type { ScribaAttachment } from '@amate/db';
import { useT, clientT } from '@/i18n/client';
import { documentAccept, fileKind, fileLimit, filesPerTurn, photoAccept } from '@/lib/scriba/file-policy';
import { FormatInkHighlighterIcon } from '../highlights/format-ink-highlighter-icon';
import { request } from '../workspace/types';
import { ChatTooltip } from './chat-tooltip';

async function uploadable(file: File): Promise<File> {
  if (file.size > 32 * 1024 * 1024) throw new Error(clientT('Selecciona un archivo más pequeño.'));
  if (/\.pdf$/i.test(file.name)) {
    const { readPdf } = await import('@/lib/pdf-text');
    return new File([await readPdf(file)], file.name + '.txt');
  }
  const kind = fileKind(file.name);
  if (!kind) throw new Error(clientT('Selecciona un archivo compatible.'));
  if (kind !== 'image' || file.size <= fileLimit) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ratio = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error(clientT('No se pudo preparar la foto.'));
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) throw new Error(clientT('No se pudo preparar la foto.'));
    return new File([blob], file.name.replace(/\.[^.]+$/, '.jpg'), { type: 'image/jpeg' });
  } finally { URL.revokeObjectURL(url); }
}

export function discardFile(url: string, conversation: string, id: string) {
  const params = new URLSearchParams({ conversation, id });
  void fetch(url + '/attachments?' + params, { method: 'DELETE' }).catch(() => undefined);
}

export function AttachmentPicker({ url, conversation, count, disabled, busy, onBusy, onFile, onError, onHighlights }: {
  onHighlights?: () => void;
  url: string; conversation: string; count: number; disabled: boolean; busy: boolean;
  onBusy: (busy: boolean) => void; onFile: (file: ScribaAttachment) => void; onError: (message: string) => void;
}) {
  const t = useT();
  const docs = useRef<HTMLInputElement>(null), photos = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); onBusy(false); }, [onBusy]);
  async function upload(input: HTMLInputElement) {
    const selection = Array.from(input.files ?? []);
    input.value = '';
    if (!selection.length || active.current || disabled) return;
    if (count + selection.length > filesPerTurn) { onError(t('Puedes adjuntar hasta tres archivos por mensaje.')); return; }
    const controller = new AbortController();
    active.current = controller;
    onBusy(true); onError('');
    try {
      for (const selected of selection) {
        const file = await uploadable(selected);
        controller.signal.throwIfAborted();
        if (file.size > fileLimit) throw new Error(t('Cada adjunto debe pesar como máximo 4 MiB después de prepararlo.'));
        const params = new URLSearchParams({ conversation });
        const saved = await request<ScribaAttachment>(url + '/attachments?' + params, {
          method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Amate-Filename': encodeURIComponent(file.name) }, body: file, signal: controller.signal,
        });
        if (controller.signal.aborted) { discardFile(url, conversation, saved.id); return; }
        onFile(saved);
      }
    } catch (error) { if (!controller.signal.aborted) onError((error as Error).message); }
    finally { active.current = null; if (!controller.signal.aborted) onBusy(false); }
  }
  return <>
    <input type="file" ref={docs} hidden multiple accept={documentAccept} onChange={e => void upload(e.currentTarget)} />
    <input type="file" ref={photos} hidden multiple accept={photoAccept} onChange={e => void upload(e.currentTarget)} />
    <Select.Root value="" onValueChange={choice => choice === 'highlights' ? onHighlights?.() : (choice === 'photo' ? photos : docs).current?.click()}>
      <ChatTooltip label={t('Añadir adjunto')} canDisable>
        <Select.Trigger type="button" className="icon-button scriba-add" disabled={disabled || busy || (!onHighlights && count >= filesPerTurn)}
          aria-label={t('Añadir adjunto')} aria-busy={busy}>
          {busy ? <LoaderCircle className="scriba-spinner" size={17} /> : <Plus size={18} />}
        </Select.Trigger>
      </ChatTooltip>
      <Select.Portal><Select.Content className="dropdown-content scriba-attach-menu" position="popper" side="top" align="start" sideOffset={8}>
        <Select.Viewport><Select.Group>
          {onHighlights && <Select.Item value="highlights" className="dropdown-item"><FormatInkHighlighterIcon size={16}/><Select.ItemText>{t('Subrayados visibles')}</Select.ItemText></Select.Item>}
          <Select.Item disabled={count >= filesPerTurn} value="file" className="dropdown-item"><FilePlus2 size={16}/><span><Select.ItemText>{t('Adjuntar archivo')}</Select.ItemText><small>{t('Excel, CSV, TSV, Word, PDF y texto')}</small></span></Select.Item>
          <Select.Item disabled={count >= filesPerTurn} value="photo" className="dropdown-item"><ImagePlus size={16}/><Select.ItemText>{t('Fotos e imágenes')}</Select.ItemText></Select.Item>
          <Select.Label className="dropdown-label">{t('Adjuntos privados durante 30 días')}</Select.Label>
        </Select.Group></Select.Viewport>
      </Select.Content></Select.Portal>
    </Select.Root>
  </>;
}
