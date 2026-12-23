import { InputRule, type InputRuleMatch } from '@tiptap/core';
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics';

export const MAX_LATEX_BYTES = 8192;
type MathKind = 'inlineMath' | 'blockMath';

function escaped(source: string, index: number): boolean {
  let slashes = 0;
  while (index > 0 && source[--index] === '\\') slashes++;
  return slashes % 2 === 1;
}

/** Keep every accepted formula representable by the shared Markdown boundary. */
export function isValidLatex(value: unknown, kind: MathKind): value is string {
  if (typeof value !== 'string' || !value || value !== value.trim() || new TextEncoder().encode(value).length > MAX_LATEX_BYTES) return false;
  if (kind === 'inlineMath' && (/[\r\n]/.test(value) || escaped(value, value.length))) return false;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '$' && !escaped(value, i)) return false;
  }
  return true;
}

/** Pandoc-style dollar boundaries avoid treating "$5 y $10" as a formula. */
export function tokenizeInlineMath(source: string, start = 0) {
  if (source[start] !== '$' || escaped(source, start) || source[start - 1] === '$' || /[$\s]/.test(source[start + 1] ?? ' ')) return undefined;
  for (let end = start + 1; end < source.length; end++) {
    if (/[\r\n]/.test(source[end]!)) return undefined;
    if (source[end] !== '$' || escaped(source, end)) continue;
    if (/\s/.test(source[end - 1]!) || /\d/.test(source[end + 1] ?? '')) return undefined;
    // Two complete math atoms may touch: $x$$y$. A leading $$ is still
    // reserved for block math, so currency and display delimiters stay text.
    if (source[end + 1] === '$' && /[$\s]/.test(source[end + 2] ?? ' ')) return undefined;
    const latex = source.slice(start + 1, end);
    return { type: 'inlineMath', raw: source.slice(start, end + 1), latex };
  }
  return undefined;
}

function inlineStart(source: string): number {
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '$' && tokenizeInlineMath(source, i)) return i;
  }
  return -1;
}

function blockToken(source: string) {
  if (!source.startsWith('$$') || source[2] === '$') return undefined;
  for (let end = 2; end < source.length - 1; end++) {
    if (source[end] !== '$' || escaped(source, end)) continue;
    if (source[end + 1] !== '$' || source[end + 2] === '$' || !/^[ \t]*(?:\r?\n|$)/.test(source.slice(end + 2))) return undefined;
    const latex = source.slice(2, end).trim();
    if (!latex) return undefined;
    return { type: 'blockMath', raw: source.slice(0, end + 2), latex };
  }
  return undefined;
}

const katexOptions = {
  throwOnError: false,
  trust: false,
  maxExpand: 1000,
  maxSize: 20,
  strict: 'ignore' as const,
};

/** Official KaTeX node views and commands; only Markdown and typing rules differ. */
export const DocumentInlineMath = InlineMath.extend({
  markdownTokenizer: {
    name: 'inlineMath',
    level: 'inline',
    start: inlineStart,
    tokenize: source => tokenizeInlineMath(source),
  },
  addInputRules() {
    return [new InputRule({
      find(text): InputRuleMatch | null {
        for (let index = 0; index < text.length; index++) {
          if (text[index] !== '$') continue;
          const token = tokenizeInlineMath(text, index);
          if (token && index + token.raw.length === text.length && isValidLatex(token.latex, 'inlineMath')) {
            return { index, text: token.raw, data: { latex: token.latex } };
          }
        }
        return null;
      },
      handler: ({ state, range, match }) => {
        state.tr.replaceWith(range.from, range.to, this.type.create({ latex: match.data?.latex }));
      },
    })];
  },
}).configure({ katexOptions: { ...katexOptions, displayMode: false } });

export const DocumentBlockMath = BlockMath.extend({
  markdownTokenizer: {
    name: 'blockMath',
    level: 'block',
    start: source => source.search(/^\$\$(?!\$)/m),
    tokenize: source => blockToken(source),
  },
  addInputRules() {
    return [new InputRule({
      find(text): InputRuleMatch | null {
        const token = blockToken(text);
        if (!token || token.raw.length !== text.length || !isValidLatex(token.latex, 'blockMath')) return null;
        return { index: 0, text: token.raw, data: { latex: token.latex } };
      },
      handler: ({ state, range, match }) => {
        const $from = state.doc.resolve(range.from);
        if (!$from.parent.isTextblock || range.from !== $from.start() || range.to !== $from.end()) return null;
        if (!$from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), this.type)) return null;
        state.tr.replaceWith($from.before(), $from.after(), this.type.create({ latex: match.data?.latex }));
      },
    })];
  },
}).configure({ katexOptions: { ...katexOptions, displayMode: true } });
