'use client';

import { Extension, type Editor } from '@tiptap/react';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { decodeDatabase, getDocumentBlockId, getDocumentBlockIds } from '@amate/editor';
import type { Doc } from 'yjs';
import { isAgentBlock } from './agent-blocks';

type Marker = { id: string; revision: number; blockId: string; label: string; open: () => void };
type MarkerState = { markers: Marker[]; decorations: DecorationSet };
const key = new PluginKey<MarkerState>('amate-document-tasks');

export function blockTaskAnchor(editor: Editor, pos: number) {
  const resolved = editor.state.doc.resolve(pos);
  const node = editor.state.doc.nodeAt(pos);
  if (!node || isAgentBlock(node)) return null;
  const doc = ySyncPluginKey.getState(editor.state)?.doc as Doc | undefined;
  const blockId = getDocumentBlockId(node) ?? (doc && getDocumentBlockIds(doc)[resolved.index(0)] || null);
  return { blockId, title: node.type.name === 'databaseBlock' ? decodeDatabase(node.attrs.spec).name : node.textContent.trim().slice(0, 500) };
}
export const TaskMarkers = Extension.create<{ document: Doc | null }>({
  name: 'amateTaskMarkers',
  addOptions: () => ({ document: null }),
  addProseMirrorPlugins() {
    const doc = this.options.document;
    return [new Plugin<MarkerState>({
      key,
      state: {
        init: () => ({ markers: [], decorations: DecorationSet.empty }),
        apply(transaction, previous) {
          const changed = transaction.getMeta(key) as Marker[] | undefined;
          if (!transaction.docChanged && !changed) return previous;
          const markers = changed ?? previous.markers;
          if (!markers.length) return { markers, decorations: DecorationSet.empty };
          const byBlock = new Map<string, Marker[]>();
          for (const marker of markers) {
            const group = byBlock.get(marker.blockId) ?? [];
            group.push(marker); byBlock.set(marker.blockId, group);
          }
          let legacy: string[] | undefined;
          const widgets: Decoration[] = [];
          transaction.doc.forEach((node, pos, index) => {
            if (isAgentBlock(node) || (node.type.name === 'databaseBlock' && decodeDatabase(node.attrs.spec).source === 'tasks')) return;
            const id = getDocumentBlockId(node);
            if (!id && doc) legacy ??= getDocumentBlockIds(doc);
            const blockId = id ?? legacy?.[index];
            if (!blockId) return;
            for (const marker of byBlock.get(blockId) ?? []) {
              widgets.push(Decoration.widget(pos + node.nodeSize, () => {
                const button = document.createElement('button');
                button.type = 'button'; button.contentEditable = 'false';
                button.className = 'task-marker'; button.textContent = marker.label;
                button.dataset.readingControl = ''; button.onclick = marker.open;
                return button;
              }, { key: marker.id + ':' + marker.revision + ':' + marker.label, side: -1, ignoreSelection: true, stopEvent: () => true }));
            }
          });
          return { markers, decorations: DecorationSet.create(transaction.doc, widgets) };
        },
      },
      props: { decorations: state => key.getState(state)?.decorations ?? DecorationSet.empty },
    })];
  },
});
export function setTaskMarkers(editor: Editor, markers: Marker[]) {
  if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, markers).setMeta('addToHistory', false));
}
