import { Node } from '@tiptap/core';
import { APP_LANGUAGE, appRefSchema, decodeAppRef, type AppRef } from './application';

export function applicationBlock(ref: AppRef) {
  return { type: 'applicationBlock', attrs: { reference: JSON.stringify(appRefSchema.parse(ref)) } };
}
export const DocumentApplication = Node.create({
  name: 'applicationBlock', group: 'applicationBlock', atom: true, isolating: true, selectable: true,
  addAttributes() {
    return { reference: { default: null, parseHTML: el => el.getAttribute('data-amate-app'),
      renderHTML: attrs => ({ 'data-amate-app': attrs.reference }) } };
  },
  parseHTML() { return [{ tag: 'div[data-amate-app]', getAttrs: el => {
    try { decodeAppRef(el.getAttribute('data-amate-app')); return null; } catch { return false; }
  } }]; },
  renderHTML: ({ node, HTMLAttributes }) => ['div', HTMLAttributes, decodeAppRef(node.attrs.reference).title],
  renderText: ({ node }) => decodeAppRef(node.attrs.reference).title,
  renderMarkdown: node => ['```' + APP_LANGUAGE, JSON.stringify(decodeAppRef(node.attrs?.reference)), '```'].join('\n'),
});
