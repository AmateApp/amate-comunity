"use client";

import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { getDocumentBlockIds } from "@amate/editor";
import type * as Y from "yjs";

type FooterState = {
  visibleIds: ReadonlySet<string>;
  anchors: ReadonlyMap<string, HTMLElement>;
  decorations: DecorationSet;
};

export const blockEditorsPluginKey = new PluginKey<FooterState>("amateBlockEditors");
export const emptyBlockEditorAnchors: ReadonlyMap<string, HTMLElement> = new Map();

// Widgets occupy space between top-level blocks, but never become document content.
// This extension is installed once; metadata transactions update the footers without
// reconfiguring the collaborative ProseMirror view.
export const BlockEditorsExtension = Extension.create<{ document: Y.Doc | null }>({
  name: "amateBlockEditors",
  addOptions: () => ({ document: null }),
  addProseMirrorPlugins() {
    const collaborationDocument = this.options.document;
    return [new Plugin<FooterState>({
      key: blockEditorsPluginKey,
      state: {
        init: () => ({ visibleIds: new Set(), anchors: emptyBlockEditorAnchors, decorations: DecorationSet.empty }),
        apply(transaction, previous) {
          const update = transaction.getMeta(blockEditorsPluginKey) as { blockIds: string[] } | undefined;
          if (!transaction.docChanged && !update) return previous;
          const visibleIds = update ? new Set(update.blockIds) : previous.visibleIds;
          if (!visibleIds.size) return { visibleIds, anchors: emptyBlockEditorAnchors, decorations: DecorationSet.empty };
          const anchors = new Map<string, HTMLElement>();
          const decorations: Decoration[] = [];
          let legacyIds: string[] | undefined;
          transaction.doc.forEach((node, position, index) => {
            let id = typeof node.attrs.blockId === "string" ? node.attrs.blockId : null;
            if (!id && collaborationDocument) {
              legacyIds ??= getDocumentBlockIds(collaborationDocument);
              id = legacyIds[index] ?? null;
            }
            if (!id || !visibleIds.has(id) || anchors.has(id)) return;
            const anchor = previous.anchors.get(id) ?? globalThis.document.createElement("div");
            anchor.className = "block-editors-footer";
            anchor.contentEditable = "false";
            anchor.dataset.blockId = id;
            anchor.setAttribute("role", "group");
            anchor.setAttribute("aria-label", "Editores de este bloque");
            anchors.set(id, anchor);
            decorations.push(Decoration.widget(position + node.nodeSize, () => anchor, {
              key: `block-editors:${id}`,
              side: -1,
              ignoreSelection: true,
              stopEvent: () => true,
            }));
          });
          return { visibleIds, anchors, decorations: DecorationSet.create(transaction.doc, decorations) };
        },
      },
      props: { decorations: state => blockEditorsPluginKey.getState(state)?.decorations ?? DecorationSet.empty },
    })];
  },
});

export function showBlockEditorFooters(editor: Editor, blockIds: string[]) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(blockEditorsPluginKey, { blockIds }).setMeta("addToHistory", false));
}
