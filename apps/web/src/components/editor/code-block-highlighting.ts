import type { Node } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { highlightCode } from '@/lib/code-highlighting';

const cache = new WeakMap<Node, ReturnType<typeof highlightCode>>();

export function codeBlockHighlight(node: Node) {
  let result = cache.get(node);
  if (!result) {
    result = highlightCode(node.textContent, node.attrs.language);
    cache.set(node, result);
  }
  return result;
}

function codeDecorations(doc: Node) {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return;
    let from = pos + 1;
    for (const token of codeBlockHighlight(node).tokens) {
      const to = from + token.text.length;
      if (token.className && to > from) decorations.push(Decoration.inline(from, to, { class: token.className }));
      from = to;
    }
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

export const codeBlockHighlighting: Plugin<DecorationSet> = new Plugin({
  state: {
    init: (_, state) => codeDecorations(state.doc),
    apply: (transaction, decorations) => transaction.docChanged ? codeDecorations(transaction.doc) : decorations,
  },
  props: {
    decorations(state) {
      return codeBlockHighlighting.getState(state);
    },
  },
});
