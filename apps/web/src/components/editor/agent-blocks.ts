"use client";

import { Extension } from '@tiptap/react';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { AGENT_BLOCK_LANGUAGE } from '@amate/editor';

export const isAgentBlock = (node: ProseMirrorNode): boolean => node.type.name === 'codeBlock' && node.attrs.language === AGENT_BLOCK_LANGUAGE;

function agentTexts(doc: ProseMirrorNode): string[] {
  const texts: string[] = [];
  doc.forEach(node => { if (isAgentBlock(node)) texts.push(node.textContent); });
  return texts;
}

/**
 * Agent blocks are always hidden in the web app, so the
 * caret never rests there and local edits cannot alter their text: joining a
 * paragraph into an invisible block would make that paragraph vanish. Whole
 * blocks can still be deleted, moved or pasted, and remote changes always apply.
 */
export const AgentBlockGuard = Extension.create({
  name: 'amateAgentBlockGuard',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('amate-agent-block-guard'),
      filterTransaction(transaction, state) {
        if (!transaction.docChanged || transaction.getMeta(ySyncPluginKey)) return true;
        const before = agentTexts(state.doc);
        if (!before.length) return true;
        const after = agentTexts(transaction.doc);
        return after.length > before.length || after.every(text => before.includes(text));
      },
      appendTransaction(_transactions, oldState, state) {
        const { selection, doc } = state;
        const inside = [selection.$from, selection.$to].find(position => position.depth > 0 && isAgentBlock(position.node(1)));
        const start = inside ? inside.before(1) : selection instanceof NodeSelection && selection.$from.depth === 0 && isAgentBlock(selection.node) ? selection.from : null;
        if (start === null) return null;
        const end = start + doc.nodeAt(start)!.nodeSize;
        const after = () => Selection.findFrom(doc.resolve(end), 1, true);
        const before = () => Selection.findFrom(doc.resolve(start), -1, true);
        // Keep moving the way the caret was going.
        const next = oldState.selection.from >= end ? before() ?? after() : after() ?? before();
        if (!next || isAgentBlock(next.$from.node(1))) return null;
        return state.tr.setSelection(next);
      },
    })];
  },
});
