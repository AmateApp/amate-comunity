"use client";


import { useT } from "@/i18n/client";
import { useMemo } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { parseMarkdown } from '@amate/editor';
import { clientSchemaExtensions } from '@/components/editor/mermaid-code-block';

const previewExtensions = clientSchemaExtensions.map(extension => extension.name === 'image' ? extension.configure({ resize: false }) : extension);

export default function VersionPreview({ markdown, snapshot }: { markdown: string; snapshot?: ReturnType<typeof parseMarkdown> }) {
  const t = useT();
  const parsed = useMemo(() => {
    try { return { content: snapshot ?? parseMarkdown(markdown) }; }
    catch { return { error: t("No se pudo mostrar el contenido de esta versión.") }; }
  }, [markdown,snapshot]);

  if (parsed.error) return <p className="form-error" role="alert">{parsed.error}</p>;
  if (!markdown.trim()) return <p>{t("Documento vacío")}</p>;
  return <FormattedVersion content={parsed.content!} />;
}

function FormattedVersion({ content }: { content: ReturnType<typeof parseMarkdown> }) {
  const t = useT();
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: previewExtensions,
    content,
    editorProps: { attributes: { class: 'amate-prose', role: 'document', 'aria-label': t("Contenido de la versión") } },
  }, [content]);

  return editor ? <EditorContent editor={editor} /> : <p role="status">{t("Cargando vista previa…")}</p>;
}
