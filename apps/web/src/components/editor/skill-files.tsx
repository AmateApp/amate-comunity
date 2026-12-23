'use client';

import { useState, type ChangeEvent } from 'react';
import { ReactNodeViewRenderer, NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import {
  SkillBinary,
  SkillCode,
  SkillImage,
  SkillInlineImage,
  isPackageLink,
  SkillProperties,
  SkillSource,
  setSkillProperty,
  skillProperties,
} from '@amate/editor';
import { SKILL_PROPERTIES_EDIT } from './skill-guard';
import { encodeUpload } from '../workspace/file-base64';
import { Fragment } from '@tiptap/pm/model';
import { useT } from '@/i18n/client';
import { request } from '../workspace/types';

function Properties({ editor, node, getPos, extension }: NodeViewProps) {
  const t = useT();
  const entry = extension.options.entry === true;
  const raw = node.textContent;
  const { values, messages, editableFields } = skillProperties(raw);
  function change(transform: (value: string) => string) {
    const pos = getPos();
    if (pos === undefined || !editor.isEditable) return;
    const live = editor.state.doc.nodeAt(pos);
    if (!live || live.type.name !== 'skillProperties') return;
    const before = live.textContent,
      after = transform(before);
    let prefix = 0,
      suffix = 0;
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++;
    while (
      suffix < Math.min(before.length, after.length) - prefix &&
      before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
    )
      suffix++;
    const inserted = after.slice(prefix, after.length - suffix);
    // insertText('') widens to the whole node. An empty YAML draft must keep it.
    editor.view.dispatch(
      editor.state.tr
        .replaceWith(
          pos + 1 + prefix,
          pos + 1 + before.length - suffix,
          inserted ? editor.schema.text(inserted) : Fragment.empty,
        )
        .setMeta(SKILL_PROPERTIES_EDIT, true),
    );
  }
  return (
    <NodeViewWrapper className="skill-properties" contentEditable={false}>
      <fieldset>
        <legend>{t(entry ? 'Propiedades de la habilidad' : 'Propiedades del archivo')}</legend>
        {entry &&
          (['name', 'description', 'license'] as const).map((key, index) => (
            <label key={key}>
              {t(['Nombre', 'Descripción', 'Licencia'][index]!)}
              {key === 'description' ? (
                <textarea
                  value={values[key] ?? ''}
                  readOnly={!editor.isEditable || !editableFields}
                  onChange={(event) => change((source) => setSkillProperty(source, key, event.target.value))}
                />
              ) : (
                <input
                  value={values[key] ?? ''}
                  readOnly={!editor.isEditable || !editableFields}
                  onChange={(event) => change((source) => setSkillProperty(source, key, event.target.value))}
                />
              )}
            </label>
          ))}
        <details open={entry ? undefined : true}>
          <summary>{t('Propiedades avanzadas (YAML)')}</summary>
          <textarea
            aria-label={t('Fuente YAML')}
            spellCheck={false}
            value={raw}
            readOnly={!editor.isEditable}
            onChange={(event) => change(() => event.target.value)}
            rows={Math.min(14, raw.split('\n').length + 1)}
          />
        </details>
        {entry && !!messages.length && (
          <small role="status">
            {t('Revisar propiedades')} · {messages.join(', ')}
          </small>
        )}
      </fieldset>
    </NodeViewWrapper>
  );
}

function CodeFile({ node }: NodeViewProps) {
  const t = useT();
  return (
    <NodeViewWrapper className="skill-source">
      <small contentEditable={false}>
        {node.type.name === 'skillCode' ? node.attrs.language : t('Fragmento de fuente')}
      </small>
      <pre spellCheck={false}>
        <NodeViewContent<'code'> as="code" />
      </pre>
    </NodeViewWrapper>
  );
}
function PortableImage({ editor, node, extension, updateAttributes }: NodeViewProps) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const inline = node.type.name === 'skillInlineImage';
  const url =
    '/api/documents/' +
    encodeURIComponent(extension.options.documentId) +
    '/skill-file?target=' +
    encodeURIComponent(node.attrs.path);
  return (
    <NodeViewWrapper as={inline ? 'span' : 'figure'} className="skill-image" contentEditable={false}>
      <img src={url} alt={node.attrs.alt} title={node.attrs.title ?? undefined} />
      {editor.isEditable ? (
        <button type="button" aria-label={t('Editar recurso')} onClick={() => setEditing(!editing)}>
          {node.attrs.path}
        </button>
      ) : (
        <span>{node.attrs.path}</span>
      )}
      {editing && (
        <span className="skill-image-fields">
          <label>
            {t('Ruta del recurso')}
            <input
              defaultValue={node.attrs.path}
              onBlur={(event) => {
                if (isPackageLink(event.target.value)) updateAttributes({ path: event.target.value });
                else event.target.value = node.attrs.path;
              }}
            />
          </label>
          <label>
            {t('Texto alternativo')}
            <input value={node.attrs.alt} onChange={(event) => updateAttributes({ alt: event.target.value })} />
          </label>
          <label>
            {t('Título')}
            <input
              value={node.attrs.title ?? ''}
              onChange={(event) => updateAttributes({ title: event.target.value || null })}
            />
          </label>
        </span>
      )}
    </NodeViewWrapper>
  );
}

function BinaryFile({ editor, node, extension }: NodeViewProps) {
  const t = useT(),
    id = extension.options.documentId as string | undefined;
  const [failed, setFailed] = useState(''),
    [message, setMessage] = useState('');
  const digest = String(node.attrs.digest);
  const endpoint = '/api/documents/' + id + '/skill-file';
  async function replace(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    try {
      if (file.size > 4 * 1024 * 1024) throw new Error(t('El archivo supera el límite de 4 MiB.'));
      const { revision } = await request<{ revision: string }>(endpoint + '?revision');
      await request(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          expectedRevision: revision,
          expectedHash: digest,
          operationId: crypto.randomUUID(),
          base64: await encodeUpload(file),
        }),
      });
      setMessage('');
    } catch (error) {
      setMessage((error as Error).message);
    }
  }
  return (
    <NodeViewWrapper className="skill-resource" contentEditable={false}>
      {id && failed !== digest && (
        <img
          key={digest}
          src={endpoint + '?hash=' + digest}
          alt={t('Vista previa del recurso')}
          onError={() => setFailed(digest)}
        />
      )}
      <code>SHA-256 {digest}</code>
      {id && extension.options.canInspect && (
        <a href={endpoint + '?download'} download>
          {t('Descargar archivo')}
        </a>
      )}
      {id && editor.isEditable && (
        <label>
          {t('Reemplazar archivo')}
          <input type="file" onChange={replace} />
        </label>
      )}
      {message && <span role="alert">{message}</span>}
    </NodeViewWrapper>
  );
}

// The fields dispatch Yjs-backed text edits themselves. An opaque NodeView keeps
// the editor's caret out of the YAML while a member is typing in the body.
function propertiesRenderer() {
  const render = ReactNodeViewRenderer(Properties);
  return (props: Parameters<typeof render>[0]) => {
    const view = render(props);
    return {
      dom: view.dom,
      update: view.update?.bind(view),
      destroy: view.destroy?.bind(view),
      stopEvent: view.stopEvent?.bind(view),
      ignoreMutation: () => true,
    };
  };
}

export const clientSkillNodes = [
  SkillProperties.extend({ addOptions: () => ({ entry: true }), addNodeView: propertiesRenderer }),
  SkillSource.extend({ addNodeView: () => ReactNodeViewRenderer(CodeFile) }),
  SkillCode.extend({ addNodeView: () => ReactNodeViewRenderer(CodeFile) }),
  SkillImage.extend({
    addOptions: () => ({ documentId: '' }),
    addNodeView: () => ReactNodeViewRenderer(PortableImage),
  }),
  SkillInlineImage.extend({
    addOptions: () => ({ documentId: '' }),
    addNodeView: () => ReactNodeViewRenderer(PortableImage, { as: 'span' }),
  }),
  SkillBinary.extend({
    addOptions: () => ({ documentId: '', canInspect: false }),
    addNodeView: () => ReactNodeViewRenderer(BinaryFile),
  }),
];
