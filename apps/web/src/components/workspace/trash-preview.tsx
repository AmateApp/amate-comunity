"use client";

import { useT } from "@/i18n/client";
import { useEffect, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { decodeSkillText, type SkillFormat, parseMarkdown, schemaExtensions } from '@amate/editor';
import { request } from './types';
export default function TrashPreview({ id }: { id: string }) {
  const t = useT();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const editor = useEditor({ immediatelyRender: false, editable: false, extensions: schemaExtensions, editorProps: { attributes: { class: 'amate-prose', 'aria-label': t("Vista previa de la página eliminada") } } });
  useEffect(() => {
    if (!editor) return;
    const controller = new AbortController();
    void request<{ markdown: string; kind: string; skillFormat?: SkillFormat }>(`/api/documents/${id}/trashed`, { signal: controller.signal }).then(item => {
      if (!controller.signal.aborted) editor.commands.setContent(item.skillFormat && item.skillFormat !== 'binary' ? decodeSkillText(item.markdown,item.skillFormat) : parseMarkdown(item.markdown));
    }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, editor]);
  return <div className="trash-preview">{loading ? <p>{t("Cargando vista previa…")}</p> : error ? <p role="alert">{t(error)}</p> : <><p className="trash-note">{t("Solo lectura. Restaura la página para volver a editarla.")}</p><EditorContent editor={editor} /></>}</div>;
}
