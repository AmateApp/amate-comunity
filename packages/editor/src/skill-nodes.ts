import { Node, type JSONContent } from '@tiptap/core';

export const skillNodeNames = [
  'skillProperties',
  'skillSource',
  'skillCode',
  'skillImage',
  'skillInlineImage',
  'skillBinary',
  'skillInline',
] as const;
export const nodeText = (node: JSONContent): string => node.text ?? (node.content ?? []).map(nodeText).join('');

function sourceNode(name: 'skillProperties' | 'skillSource' | 'skillCode') {
  return Node.create({
    name,
    group: 'skillBlock',
    content: 'text*',
    marks: '',
    code: true,
    defining: true,
    isolating: true,
    whitespace: 'pre',
    addAttributes: () => (name === 'skillCode' ? { language: { default: null } } : {}),
    renderHTML: () => ['pre', { 'data-skill-source': name }, ['code', 0]],
    renderMarkdown: nodeText,
  });
}

export const SkillInline = Node.create({
  name: 'skillInline',
  group: 'inline',
  inline: true,
  content: 'text*',
  marks: '',
  code: true,
  isolating: true,
  renderHTML: () => ['code', { 'data-skill-inline': '' }, 0],
  renderMarkdown: nodeText,
});
export const SkillProperties = sourceNode('skillProperties').extend({ atom: true, selectable: false });
export const SkillSource = sourceNode('skillSource');
export const SkillCode = sourceNode('skillCode');
export const SkillImage = Node.create({
  name: 'skillImage',
  group: 'skillBlock',
  atom: true,
  draggable: true,
  addAttributes: () => ({ path: { default: '' }, alt: { default: '' }, title: { default: null } }),
  renderHTML: ({ node }) => ['span', {}, String(node.attrs.alt || node.attrs.path)],
  renderMarkdown: (node) => {
    const alt = String(node.attrs?.alt ?? '')
      .replaceAll('\\', '\\\\')
      .replaceAll('[', '\\[')
      .replaceAll(']', '\\]');
    const path = String(node.attrs?.path);
    const title = String(node.attrs?.title ?? '').replace(/(["\\])/g, '\\$1');
    return `![${alt}](<${path}>${title ? ' "' + title + '"' : ''})`;
  },
});
export const SkillInlineImage = SkillImage.extend({ name: 'skillInlineImage', group: 'inline', inline: true });
export const SkillBinary = Node.create({
  name: 'skillBinary',
  group: 'skillBlock',
  atom: true,
  isolating: true,
  addAttributes: () => ({ digest: { default: '' } }),
  renderHTML: ({ node }) => ['code', {}, 'SHA-256 ' + String(node.attrs.digest)],
  renderMarkdown: (node) => 'SHA-256 ' + String(node.attrs?.digest),
});

/** Relative Markdown destination. Navigation resolves this against the source file's package. */
export function isPackageLink(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !!value &&
    value.length <= 2048 &&
    !/^[/\\#?]|^[a-z][a-z0-9+.-]*:|[<>\\]/i.test(value) &&
    !Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  );
}
