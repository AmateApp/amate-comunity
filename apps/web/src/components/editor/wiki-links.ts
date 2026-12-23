"use client";

import { Extension } from '@tiptap/react';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

// `[[Page title]]` is how agents link a page by title. The text stays as
// written in the document; people see only the title, as a link.
export const OPEN_PAGE_EVENT = 'amate:open-page';
export type OpenPageDetail = { title: string };

/** Case, accent and spacing-insensitive, like the knowledge engine's title matching. */
export const titleKey = (value: string): string => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

const listeners = new Set<() => void>();
let known: ReadonlySet<string> | null = null;
/** Titles of the pages the reader can open; `null` while unknown, so no link looks broken meanwhile. */
export function setPageTitles(titles: readonly string[] | null) {
  known = titles && new Set(titles.map(titleKey));
  for (const listener of listeners) listener();
}

interface WikiLink { from: number; to: number; open: number; close: number; title: string }
const pluginKey = new PluginKey<WikiLink[]>('amate-wiki-links');

function findLinks(doc: ProseMirrorNode): WikiLink[] {
  const links: WikiLink[] = [];
  doc.descendants((node, position) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    // Anything that is not plain text becomes a gap, so offsets stay aligned and code spans never match.
    let text = '';
    node.forEach(child => { text += child.isText && !child.marks.some(mark => mark.type.name === 'code' || mark.type.name === 'link') ? child.text! : '\n'.repeat(child.nodeSize); });
    for (const match of text.matchAll(/\[\[([^[\]|\n]{1,200})(?:\|([^[\]\n]{1,200}))?\]\]/g)) {
      const from = position + 1 + match.index;
      const to = from + match[0].length;
      // With an alias, only the alias is shown: `[[Target|alias]]`.
      const open = match[2] === undefined ? from + 2 : from + 2 + match[1]!.length + 1;
      if (match[1]!.trim()) links.push({ from, to, open, close: to - 2, title: match[1]!.trim() });
    }
    return false;
  });
  return links;
}

function decorations(state: EditorState, editable: boolean): DecorationSet {
  const links = pluginKey.getState(state) ?? [];
  const { from, to } = state.selection;
  const items: Decoration[] = [];
  for (const link of links) {
    // While the caret touches a link its source is shown, so it can be edited.
    if (editable && from <= link.to && to >= link.from) continue;
    const missing = known !== null && !known.has(titleKey(link.title));
    items.push(
      Decoration.inline(link.from, link.open, { class: 'wiki-link-syntax' }),
      Decoration.inline(link.open, link.close, { class: missing ? 'wiki-link wiki-link-missing' : 'wiki-link', 'data-page-title': link.title }),
      Decoration.inline(link.close, link.to, { class: 'wiki-link-syntax' }),
    );
  }
  return DecorationSet.create(state.doc, items);
}

const linkTitle = (event: Event): string | undefined => event.target instanceof Element ? event.target.closest<HTMLElement>('.wiki-link')?.dataset.pageTitle : undefined;
const plainClick = (event: MouseEvent) => event.button === 0 && !event.shiftKey && !event.altKey;

export const WikiLinks = Extension.create({
  name: 'amateWikiLinks',
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [new Plugin<WikiLink[]>({
      key: pluginKey,
      state: {
        init: (_config, state) => findLinks(state.doc),
        apply: (transaction, links) => transaction.docChanged ? findLinks(transaction.doc) : links,
      },
      view(view) {
        // Redraw when the set of known pages changes.
        const refresh = () => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(pluginKey, true).setMeta('addToHistory', false)); };
        listeners.add(refresh);
        return { destroy: () => { listeners.delete(refresh); } };
      },
      props: {
        decorations: state => decorations(state, editor.isEditable),
        handleDOMEvents: {
          // Keep the caret out of the link: moving it there would swap the link for its source under the pointer.
          mousedown(_view, event) {
            if (!plainClick(event) || !linkTitle(event)) return false;
            event.preventDefault();
            return true;
          },
          click(_view, event) {
            const title = plainClick(event) ? linkTitle(event) : undefined;
            if (!title) return false;
            event.preventDefault();
            window.dispatchEvent(new CustomEvent<OpenPageDetail>(OPEN_PAGE_EVENT, { detail: { title } }));
            return true;
          },
        },
      },
    })];
  },
});
