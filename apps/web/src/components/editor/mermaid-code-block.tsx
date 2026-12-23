"use client";

import { clientSkillNodes } from './skill-files';
import { useLayoutEffect, useState } from 'react';
import CodeBlock from '@tiptap/extension-code-block';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type NodeViewProps } from '@tiptap/react';
import { AGENT_BLOCK_LANGUAGE, schemaExtensions } from '@amate/editor';
import { ClientVoiceNote } from './voice-note';
import { ClientImage } from './image-controls';
import { Code2, GitFork } from 'lucide-react';
import { CodeToolbar } from './code-toolbar';
import { useT } from '@/i18n/client';
import { codeBlockHighlight, codeBlockHighlighting } from './code-block-highlighting';
import { MermaidPreview } from './mermaid-preview';
import { AgentBlockGuard } from './agent-blocks';
import { ClientApplication } from './applications/application-node';
import { ClientDatabase } from './databases/database-node';
import { WikiLinks } from './wiki-links';
import { ReadingCopyButton } from './reading-copy-button';

export function mermaidBlock() {
  return {
    type: 'codeBlock',
    attrs: { language: 'mermaid' },
    content: [{ type: 'text', text: 'flowchart TD\n    A[Inicio] --> B{Decisión}\n    B -->|Sí| C[Continuar]\n    B -->|No| D[Fin]' }],
  };
}

function CodeBlockView({ editor, node, getPos, HTMLAttributes, updateAttributes }: NodeViewProps) {
  const t = useT();
  const [sourceOpen, setSourceOpen] = useState(false);
  const language: string | null = node.attrs.language;
  const mermaid = language === 'mermaid';
  const { detected } = codeBlockHighlight(node);
  const cursorInside = useEditorState({ editor, selector: ({ editor: current }) => {
    const position = getPos();
    const { $from } = current.state.selection;
    return typeof position === 'number' && $from.depth > 0 && $from.before() === position;
  } });
  const showSource = !mermaid || (editor.isEditable && (sourceOpen || cursorInside));

  useLayoutEffect(() => {
    if (!sourceOpen || !editor.isEditable) return;
    const position = getPos();
    if (typeof position !== 'number') return;
    // The source must be visible before ProseMirror restores its DOM selection.
    editor.commands.setTextSelection(position + 1);
    editor.view.focus();
  }, [sourceOpen, editor, getPos]);

  function toggleSource() {
    const position = getPos();
    if (typeof position !== 'number') return;
    if (showSource) editor.chain().focus().setNodeSelection(position).run();
    setSourceOpen(!showSource);
  }

  return <NodeViewWrapper {...HTMLAttributes} className={mermaid ? 'mermaid-block' : 'code-block'} data-type={mermaid ? 'mermaid' : undefined}>
    {!mermaid && node.attrs.language !== AGENT_BLOCK_LANGUAGE && <CodeToolbar
      source={node.textContent} language={language} detected={detected}
      change={editor.isEditable ? value => { if (editor.isEditable) updateAttributes({ language: value || null }); } : undefined} />}
    {mermaid && <>
      <div className="mermaid-heading" contentEditable={false}>
        <span><GitFork size={15} aria-hidden="true" />Mermaid</span>
        <div className="mermaid-actions"><ReadingCopyButton text={node.textContent} />
          {editor.isEditable && <button type="button" onClick={toggleSource} aria-expanded={showSource}><Code2 size={14} aria-hidden="true" />{showSource ? t('Ocultar código') : t('Editar código')}</button>}
        </div>
      </div>
      <MermaidPreview source={node.textContent} />
    </>}
    <pre hidden={!showSource}><NodeViewContent<'code'> as="code" style={mermaid ? undefined : { whiteSpace: 'inherit' }} className={node.attrs.language ? `language-${node.attrs.language}` : undefined} aria-label={mermaid ? t('Código Mermaid') : undefined} spellCheck={false} /></pre>
  </NodeViewWrapper>;
}

const ClientCodeBlock = CodeBlock.extend({
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), codeBlockHighlighting];
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView, { attrs: ({ node }) => ({ 'data-agent-block': String(node.attrs.language === AGENT_BLOCK_LANGUAGE) }) });
  },
});

// The schema remains identical to the server's. Mermaid diagrams and agent
// blocks are normal codeBlocks with a browser-only node view.
export const clientSchemaExtensions = [
  ...schemaExtensions.map(extension => {
    const skill = clientSkillNodes.find(node => node.name === extension.name);
    if (skill) return skill;
    if (extension.name === 'voiceNote') return ClientVoiceNote;
    if (extension.name === 'image') return ClientImage;
    if (extension.name === 'applicationBlock') return ClientApplication;
    if (extension.name === 'databaseBlock') return ClientDatabase;
    return extension.name === 'starterKit' ? extension.configure({ codeBlock: false }) : extension;
  }),
  ClientCodeBlock,
  AgentBlockGuard,
  WikiLinks,
];
