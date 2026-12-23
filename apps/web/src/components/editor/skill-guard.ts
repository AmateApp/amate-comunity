'use client';

import { Extension } from '@tiptap/react';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { AllSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { AGENT_BLOCK_LANGUAGE } from '@amate/editor';

/** Marks the edits made by the property fields, the only local writers of the YAML. */
export const SKILL_PROPERTIES_EDIT = 'skillPropertiesEdit';
/** Blocks that only exist inside Amate and have no portable Markdown source. */
const workspaceBlocks = new Set(['applicationBlock', 'databaseBlock', 'voiceNote']);
const fileBlocks = new Set(['skillCode', 'skillBinary']);

export const isSkillProperties = (node?: ProseMirrorNode | null) => node?.type.name === 'skillProperties';
/** A code or binary file is one block. It has no body where other blocks fit. */
export const isSingleBlockFile = (doc: ProseMirrorNode) => fileBlocks.has(doc.firstChild?.type.name ?? '');
/** First position available to ordinary blocks. */
export const skillBodyStart = (doc: ProseMirrorNode) => (isSkillProperties(doc.firstChild) ? doc.firstChild!.nodeSize : 0);

function unportable(doc: ProseMirrorNode) {
  let count = 0;
  doc.descendants((node) => {
    const { name } = node.type;
    if (workspaceBlocks.has(name) || fileBlocks.has(name) || (name === 'codeBlock' && node.attrs.language === AGENT_BLOCK_LANGUAGE))
      count++;
    return !node.isTextblock;
  });
  return count;
}

/** Whether a local edit still leaves a file that the collaboration server can materialize. */
export function keepsSkillFile(before: ProseMirrorNode, after: ProseMirrorNode, portable: boolean) {
  const first = before.firstChild,
    next = after.firstChild;
  if (isSingleBlockFile(before))
    return next?.type === first!.type && next.attrs.digest === first!.attrs.digest && after.childCount <= before.childCount;
  if (isSkillProperties(first) && (!isSkillProperties(next) || next!.textContent !== first!.textContent)) return false;
  let properties = 0;
  after.forEach((node) => {
    if (isSkillProperties(node)) properties++;
  });
  if (properties > (isSkillProperties(first) ? 1 : 0)) return false;
  return !(portable || isSkillProperties(first)) || unportable(after) <= unportable(before);
}

/**
 * The YAML text lives in the document but is edited through its fields. Without
 * this guard the initial caret rests inside it, so a toolbar button or a key
 * pressed before the browser reports a click would rewrite the properties.
 * Remote changes and undo arrive through Yjs and always apply.
 */
export const SkillFileGuard = Extension.create<{ portable: boolean }>({
  name: 'amateSkillFileGuard',
  addOptions: () => ({ portable: false }),
  addProseMirrorPlugins() {
    const { portable } = this.options;
    return [
      new Plugin({
        key: new PluginKey('amate-skill-file-guard'),
        props: {
          handleDOMEvents: {
            // Entering with the keyboard finds the uneditable fields first, so the
            // browser places no caret. Draw the one the editor already has.
            focus(view) {
              if (skillBodyStart(view.state.doc))
                requestAnimationFrame(() => {
                  if (!view.isDestroyed && view.hasFocus() && !view.dom.contains(document.getSelection()?.anchorNode ?? null))
                    view.focus();
                });
              return false;
            },
          },
        },
        filterTransaction(transaction, state) {
          if (!transaction.docChanged || transaction.getMeta(ySyncPluginKey) || transaction.getMeta(SKILL_PROPERTIES_EDIT))
            return true;
          return keepsSkillFile(state.doc, transaction.doc, portable);
        },
        appendTransaction(transactions, _oldState, state) {
          const { doc, selection, schema } = state;
          // Select all takes the text of a code file, so typing replaces it in place.
          if (doc.firstChild?.type.name === 'skillCode' && selection instanceof AllSelection)
            return state.tr.setSelection(TextSelection.create(doc, 1, doc.firstChild.nodeSize - 1));
          const start = skillBodyStart(doc);
          if (!start) return null;
          const local = transactions.some((tr) => tr.docChanged && !tr.getMeta(ySyncPluginKey));
          if (doc.childCount === 1) {
            // Removing the last block leaves a line where the body can continue.
            if (!local) return null;
            const tr = state.tr.insert(start, schema.nodes.paragraph!.create());
            return tr.setSelection(TextSelection.create(tr.doc, start + 1));
          }
          if (selection.from >= start) return null;
          const first = Selection.findFrom(doc.resolve(start), 1, true);
          if (!first) return null;
          return state.tr.setSelection(
            selection.to > first.from ? TextSelection.between(first.$from, doc.resolve(selection.to)) : first,
          );
        },
      }),
    ];
  },
});
