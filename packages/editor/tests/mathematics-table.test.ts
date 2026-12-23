import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { parseMarkdown, serializeMarkdown } from '../src';

function mathSources(node: JSONContent): string[] {
  return [
    ...(node.type === 'inlineMath' ? [String(node.attrs?.latex)] : []),
    ...(node.content ?? []).flatMap(mathSources),
  ];
}

describe('LaTeX inside GFM tables', () => {
  it('preserves pipes, backslashes, verbatim text and significant spaces exactly', () => {
    const sources = [String.raw`\|x\|`, '|x|', String.raw`\text{a  b}`, String.raw`\verb!a|b!`, String.raw`\text{Precio: \$5}`];
    const markdown = ['| Fórmula |', '| --- |', ...sources.map(source => `| $${source}$ |`), '', 'Después.'].join('\n');
    const document = parseMarkdown(markdown);
    expect(mathSources(document)).toEqual(sources);
    const exported = serializeMarkdown(document);
    expect(mathSources(parseMarkdown(exported))).toEqual(sources);
    expect(serializeMarkdown(parseMarkdown(exported))).toBe(exported);
    expect(document.content?.at(-1)?.content?.[0]?.text).toBe('Después.');
  });

  it('does not turn code, escaped dollars or following text into a formula', () => {
    const markdown = String.raw`| Código | Fórmula |
| --- | --- |
| \`$a|b$\` | $\|x\|$ |
| \$literal\$ | $\text{a  b}$ |

Texto $y$ fuera.`.replaceAll('\\`', '`');
    const document = parseMarkdown(markdown);
    expect(mathSources(document)).toEqual([String.raw`\|x\|`, String.raw`\text{a  b}`, 'y']);
    const exported = serializeMarkdown(document);
    const imported = parseMarkdown(exported);
    expect(mathSources(imported)).toEqual(mathSources(document));
    expect(JSON.stringify(imported)).toContain('$a|b$');
    expect(JSON.stringify(imported)).toContain('$literal$');
  });

  it('preserves formulas nested in emphasis and links, and renders deterministically', () => {
    const document = parseMarkdown(String.raw`| Expresión |
| --- |
| **$\|x\|$** y [$\text{a  b}$](https://example.com) |`);
    const first = serializeMarkdown(document);
    expect(serializeMarkdown(document)).toBe(first);
    expect(mathSources(parseMarkdown(first))).toEqual([String.raw`\|x\|`, String.raw`\text{a  b}`]);
  });

  it('retains adjacent formulas and the block immediately following a table', () => {
    for (const following of ['# Encabezado', '- Elemento', '```\ncódigo\n```']) {
      const document = parseMarkdown(['| Código | Fórmula |', '| --- | --- |', '| `$a|b$` | $x$$\\|y\\|$ |', following].join('\n'));
      expect(mathSources(document)).toEqual(['x', String.raw`\|y\|`]);
      expect(document.content).toHaveLength(2);
      expect(document.content?.[1]?.type).toBe(following.startsWith('#') ? 'heading' : following.startsWith('-') ? 'bulletList' : 'codeBlock');
      expect(mathSources(parseMarkdown(serializeMarkdown(document)))).toEqual(mathSources(document));
    }
  });
});
