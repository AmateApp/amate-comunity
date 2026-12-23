"use client";


import { useT } from "@/i18n/client";
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { ImagePlus, Loader2, X } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { compactImage } from './compact-image';
import { IMAGE_ACCEPT, MAX_IMAGE_BYTES } from '@/lib/image-policy';
import { changeBlock } from './block-history';

export function useImageUpload(editor: Editor, documentId: string) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [alt, setAlt] = useState('');
  const [preview, setPreview] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const anchor = useRef<number | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const mapAnchor = ({ transaction }: { transaction: import('@tiptap/pm/state').Transaction }) => {
      if (anchor.current !== null) anchor.current = transaction.mapping.map(anchor.current, 1);
    };
    editor.on('transaction', mapAnchor);
    return () => { editor.off('transaction', mapAnchor); controller.current?.abort(); };
  }, [editor]);
  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const rememberPosition = useCallback((position?: number) => {
    if (position !== undefined) { anchor.current = position; return; }
    const { $from } = editor.state.selection;
    anchor.current = $from.depth ? $from.before(1) : $from.pos;
    const node = editor.state.doc.nodeAt(anchor.current);
    if (node && !(node.type.name === 'paragraph' && !node.content.size)) anchor.current += node.nodeSize;
  }, [editor]);

  const openImage = useCallback((position?: number) => {
    if (busy.current) return;
    rememberPosition(position);
    setFile(null); setAlt(''); setError(''); setOpen(true);
  }, [rememberPosition]);

  const upload = useCallback(async (selected: File, position?: number, description?: string) => {
    if (busy.current || editor.isDestroyed || !editor.isEditable) return;
    if (!IMAGE_ACCEPT.split(',').includes(selected.type)) { setError(t("Selecciona una imagen PNG, JPG, WebP o GIF.")); return; }
    if (!selected.size || selected.size > MAX_IMAGE_BYTES) { setError(t("La imagen debe pesar entre 1 byte y 4 MB.")); return; }
    if (position !== undefined || anchor.current === null) rememberPosition(position);
    busy.current = true; setPending(true); setError('');
    const abort = new AbortController(); controller.current = abort;
    try {
      const body = new FormData(); body.set('file', await compactImage(selected));
      const response = await fetch(`/api/documents/${documentId}/images`, { method: 'POST', body, signal: abort.signal });
      const result = await response.json().catch(() => null) as { src?: string; error?: { message?: string } } | null;
      if (!response.ok || !result?.src) throw new Error(result?.error?.message || t("No se pudo subir la imagen. Intenta de nuevo."));
      if (editor.isDestroyed || !editor.isEditable) return;
      const from = Math.min(anchor.current ?? editor.state.doc.content.size, editor.state.doc.content.size);
      const existing = editor.state.doc.nodeAt(from);
      const to = existing?.type.name === 'paragraph' && !existing.content.size ? from + existing.nodeSize : from;
      const image = { type: 'image', attrs: { src: result.src, alt: (description ?? selected.name.replace(/\.[^.]+$/, '')).slice(0, 500) } };
      changeBlock(editor, () => editor.chain().focus().insertContentAt({ from, to }, [image, ...(to === editor.state.doc.content.size ? [{ type: 'paragraph' }] : [])]).run());
      setOpen(false); setFile(null);
    } catch (cause) {
      if (!abort.signal.aborted) setError(cause instanceof TypeError ? t("No se pudo conectar. Revisa tu conexión e intenta subir la imagen de nuevo.") : cause instanceof Error ? cause.message : t("No se pudo subir la imagen. Intenta de nuevo."));
    } finally {
      busy.current = false; anchor.current = null; controller.current = null;
      if (!abort.signal.aborted) setPending(false);
    }
  }, [documentId, editor, rememberPosition]);

  const ui = <>
    {pending && <div className="image-upload-status" role="status"><Loader2 size={14} className="spin" />{t("Subiendo imagen…")}</div>}
    {error && !open && <div className="image-upload-error" role="alert"><span>{t(error)}</span><button type="button" className="icon-button" aria-label={t("Cerrar error de imagen")} onClick={() => setError('')}><X size={14} /></button></div>}
    <Dialog open={open} onOpenChange={value => { if (!busy.current) { setOpen(value); if (!value) anchor.current = null; } }} title={t("Añadir imagen")} description={t("Sube una imagen PNG, JPG, WebP o GIF de hasta 4 MB.")}>
      <form onSubmit={event => { event.preventDefault(); if (file) void upload(file, undefined, alt); }}>
        <label className="image-file-field" htmlFor="block-image-file">{preview ? <img src={preview} alt={t("Vista previa")} /> : <><ImagePlus size={28} /><span>{t("Seleccionar imagen")}</span></>}<input id="block-image-file" type="file" accept={IMAGE_ACCEPT} disabled={pending} onChange={event => { const selected = event.target.files?.[0] ?? null; setFile(selected); setAlt(selected?.name.replace(/\.[^.]+$/, '') ?? ''); setError(''); }} /></label>
        {file && <p className="image-file-name">{file.name}</p>}
        <label className="field-label" htmlFor="block-image-alt">{t("Descripción de la imagen")}</label>
        <input className="input" id="block-image-alt" value={alt} onChange={event => setAlt(event.target.value)} maxLength={500} placeholder={t("Describe la imagen para quienes usan un lector de pantalla")} disabled={pending} />
        {error && <p className="image-upload-error" role="alert">{t(error)}</p>}
        <div className="dialog-actions"><Button variant="ghost" onClick={() => setOpen(false)} disabled={pending}>{t("Cancelar")}</Button><Button type="submit" disabled={!file || pending}>{pending ? <><Loader2 size={14} className="spin" />{t("Subiendo…")}</> : t("Insertar imagen")}</Button></div>
      </form>
    </Dialog>
  </>;
  return { openImage, upload, ui, pending };
}
