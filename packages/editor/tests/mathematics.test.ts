import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import katex from 'katex';
import * as Y from 'yjs';
import {
  createDocument, readDocument, editDocument, editSection, validateDocument,
  parseMarkdown, serializeMarkdown, validateDocumentJson, InvalidMarkdownError,
  MAX_LATEX_BYTES, isValidLatex,
} from '../src';
import { DocumentBlockMath, DocumentInlineMath } from '../src/mathematics';

function formulas(json: JSONContent): JSONContent[] {
  return [ ...(json.type === 'inlineMath' || json.type === 'blockMath' ? [json] : []), ...(json.content ?? []).flatMap(formulas) ];
}

function roundTrip(markdown: string) {
  const first = parseMarkdown(markdown);
  const serialized = serializeMarkdown(first);
  const second = parseMarkdown(serialized);
  expect(formulas(second)).toEqual(formulas(first));
  expect(serializeMarkdown(second)).toBe(serialized);
  return { first, serialized, second };
}

describe('scientific formulas at the shared document boundary', () => {
  it('round-trips inline and multiline block LaTeX without consuming surrounding content', () => {
    const { first, serialized } = roundTrip(String.raw`Una identidad: $E = mc^2$ y $\frac{a}{b}$.

$$
\begin{aligned}
\int_0^1 x^2\,dx &= \frac{1}{3} \\
\sum_{i=1}^{n} i &= \frac{n(n+1)}{2}
\end{aligned}
$$

Después.`);
    expect(formulas(first).map(node => node.type)).toEqual(['inlineMath', 'inlineMath', 'blockMath']);
    expect(serialized).toContain('$E = mc^2$');
    expect(serialized).toContain('\\int_0^1');
    expect(first.content?.at(-1)?.content?.[0]?.text).toBe('Después.');
    expect(roundTrip('$$x^2$$').first.content?.[0]?.type).toBe('blockMath');
  });

  it('keeps currencies, escaped delimiters, code and malformed delimiters as literal content', () => {
    for (const markdown of [
      'Cuesta $5 y $10.', 'Entre $5-$10.', '$ x $', '$x$2', '$x', '$$x', '$$$x$$$',
      String.raw`Escribe \$x\$ para mostrar la sintaxis.`,
      '`$x$` y `$$x$$`', '```latex\n$x$\n$$y$$\n```',
      '$antes\ndespués$',
    ]) {
      const { first } = roundTrip(markdown);
      expect(formulas(first), markdown).toEqual([]);
    }
    const literal = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Usa $x$ y \\$y\\$ literalmente.' }] }] };
    expect(parseMarkdown(serializeMarkdown(literal))).toEqual(literal);
    expect(serializeMarkdown(parseMarkdown('`$x$`'))).toBe('`$x$`');
  });

  it('preserves escaped dollars and LaTeX backslashes inside formulas', () => {
    const { first } = roundTrip(String.raw`$\text{Precio: \$5} + \alpha$`);
    expect(formulas(first)[0]?.attrs?.latex).toBe(String.raw`\text{Precio: \$5} + \alpha`);
  });

  it('round-trips adjacent formulas and a following digit without changing currency parsing', () => {
    const json: JSONContent = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'inlineMath', attrs: { latex: 'x' } },
      { type: 'inlineMath', attrs: { latex: 'y' } },
      { type: 'text', text: '2 veces.' },
    ] }] };
    const markdown = serializeMarkdown(json);
    expect(markdown).toBe('$x$$y$&#50; veces.');
    expect(parseMarkdown(markdown)).toEqual(json);
    expect(serializeMarkdown(parseMarkdown(markdown))).toBe(markdown);
    const privateUseText = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '\uE000'.repeat(1000) + '$x$' }] }] };
    expect(parseMarkdown(serializeMarkdown(privateUseText))).toEqual(privateUseText);
  });

  it('supports inline formulas in lists, quotes and table cells', () => {
    const { first } = roundTrip(String.raw`- La raíz es $\sqrt{x}$.

> Probabilidad $P(A \mid B)$.

| Fórmula | Valor |
| --- | --- |
| $\frac{a}{b}$ | $\alpha$ |
| $\lvert x\rvert$ | $x^2$ |`);
    expect(formulas(first)).toHaveLength(6);
  });

  it('preserves formulas through Yjs updates, revisions and section edits', () => {
    const doc = createDocument('# Ciencia\n\n$x^2$\n\n$$\n\\sum_i x_i\n$$');
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    expect(readDocument(copy)).toEqual(readDocument(doc));
    expect(() => validateDocument(copy)).not.toThrow();
    const before = readDocument(copy);
    editDocument(copy, before.revision, '# Ciencia\n\n$E=mc^2$');
    const after = readDocument(copy);
    expect(after.revision).not.toBe(before.revision);
    const section = after.sections[0]!;
    editSection(copy, section.id, section.hash, '# Ciencia\n\n$$\n\\int_a^b f(x)\\,dx\n$$');
    const final = readDocument(copy);
    expect(final.sections[0]?.id).toBe(section.id);
    expect(final.markdown).toContain('\\int_a^b');
    expect(() => validateDocument(copy)).not.toThrow();
  });

  it('validates formula attributes while retaining incomplete LaTeX for safe rendering', () => {
    const doc = (latex: unknown, type = 'inlineMath'): JSONContent => ({ type: 'doc', content: type === 'inlineMath'
      ? [{ type: 'paragraph', content: [{ type, attrs: { latex } }] }]
      : [{ type, attrs: { latex } }] });
    for (const latex of ['', ' ', ' x ', 'x\\', null, 123, 'x'.repeat(MAX_LATEX_BYTES + 1), 'é'.repeat(MAX_LATEX_BYTES / 2 + 1), 'unescaped $dollar', 'x\ny']) {
      expect(() => validateDocumentJson(doc(latex))).toThrow(InvalidMarkdownError);
    }
    expect(() => validateDocumentJson(doc('x\ny', 'blockMath'))).not.toThrow();
    expect(() => validateDocumentJson(doc('x'.repeat(MAX_LATEX_BYTES)))).not.toThrow();
    expect(isValidLatex(String.raw`\frac{1}{`, 'inlineMath')).toBe(true);
    expect(() => roundTrip(String.raw`$\unknowncommand{<script>alert(1)</script>}$`)).not.toThrow();
    expect(() => validateDocumentJson({ type: 'doc', content: [{ type: 'blockMath', attrs: { latex: 'x', onclick: 'alert(1)' } }] })).toThrow(InvalidMarkdownError);
  });

  it('renders invalid or untrusted LaTeX without HTML injection or executable links', () => {
    for (const extension of [DocumentInlineMath, DocumentBlockMath]) {
      const options = extension.options.katexOptions;
      expect(options).toMatchObject({ trust: false, throwOnError: false, maxExpand: 1000, maxSize: 20 });
      for (const latex of [
        String.raw`\frac{1}{`,
        String.raw`\href{javascript:alert(1)}{clic}`,
        String.raw`\htmlClass{malicious}{x}`,
        String.raw`\unknown{<script>alert(1)</script>}`,
        String.raw`\includegraphics{https://example.com/track.png}`,
      ]) {
        const rendered = katex.renderToString(latex, options);
        expect(rendered).not.toMatch(/<(?:a|img|script)\b/);
        expect(rendered).not.toContain('class="malicious"');
      }
    }
  });
});
