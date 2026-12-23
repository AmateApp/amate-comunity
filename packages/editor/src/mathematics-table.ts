import type { JSONContent, MarkdownToken } from '@tiptap/core';
import { Table } from '@tiptap/extension-table';
import { tokenizeInlineMath } from './mathematics';

/** Local placeholders keep GFM's pipe and whitespace normalization out of LaTeX. */
function placeholders(source: string) {
  let prefix: string;
  do {
    prefix = `\uE001${Math.random().toString(36).slice(2, 10).padEnd(8, '0')}\uE002`;
  } while (source.includes(prefix));
  const values: string[] = [];
  const pattern = new RegExp(`${prefix}([0-9a-z]{8})\uE003`, 'g');
  return {
    protect(value: string) {
      const index = values.push(value) - 1;
      return `${prefix}${index.toString(36).padStart(8, '0')}\uE003`;
    },
    restore(value: string) {
      return value.replace(pattern, (match, index: string) => values[parseInt(index, 36)] ?? match);
    },
  };
}

/** Backtick code spans and escaped dollars retain the ordinary Markdown rules. */
function protectLine(line: string, protect: (value: string) => string): string {
  let result = '';
  let position = 0;
  let start = 0;
  while (position < line.length) {
    if (line[position] === '\\') { position += 2; continue; }
    if (line[position] === '`') {
      let length = 1;
      while (line[position + length] === '`') length++;
      let closing = position + length;
      let found = false;
      while (closing < line.length) {
        if (line[closing] !== '`') { closing++; continue; }
        let closeLength = 1;
        while (line[closing + closeLength] === '`') closeLength++;
        if (closeLength === length) { position = closing + closeLength; found = true; break; }
        closing += closeLength;
      }
      if (!found) position += length;
      continue;
    }
    const token = line[position] === '$'
      ? position === start && start > 0 ? tokenizeInlineMath(line.slice(position)) : tokenizeInlineMath(line, position)
      : undefined;
    if (token) {
      result += line.slice(start, position) + protect(token.raw);
      position += token.raw.length;
      start = position;
    } else position++;
  }
  return result + line.slice(start);
}

/** Preserve formula source before marked splits a table into its cells. */
export const DocumentMathTable = Table.extend({
  markdownTokenizer: {
    ...Table.config.markdownTokenizer!,
    tokenize(source, tokens, helpers) {
      const blank = source.indexOf('\n\n');
      const candidate = blank < 0 ? source : source.slice(0, blank);
      const lines = candidate.split('\n');
      if (lines.length < 2 || !/^[ \t|:]*-[ \t|:-]*$/.test(lines[1]!) || !lines[1]!.includes('|')) return undefined;
      const codec = placeholders(candidate);
      const protectedSource = lines.map(line => protectLine(line, codec.protect)).join('\n');
      if (protectedSource === candidate) return Table.config.markdownTokenizer!.tokenize(source, tokens, helpers);
      const token = helpers.blockTokens(protectedSource)[0];
      if (token?.type !== 'table' || !token.raw) return undefined;
      const restoreCell = (cell: { text: string; tokens?: MarkdownToken[] }) => {
        const text = codec.restore(cell.text);
        return { ...cell, text, tokens: helpers.inlineTokens(text) };
      };
      // blockTokens queues inline work against its original arrays. Give the
      // returned cells fresh arrays so that deferred work cannot overwrite them.
      const table = token as MarkdownToken & {
        header: { text: string; tokens?: MarkdownToken[] }[];
        rows: { text: string; tokens?: MarkdownToken[] }[][];
      };
      // A GFM table has exactly one line per header, separator and body row.
      // Count rows rather than a trailing empty line so adjacent headings or
      // lists remain outside this token, including with upstream code pipes.
      const lineCount = 2 + table.rows.length;
      const rawLength = source.split('\n').slice(0, lineCount).join('\n').length;
      return {
        ...table,
        raw: source.slice(0, rawLength + (source[rawLength] === '\n' ? 1 : 0)),
        header: table.header.map(restoreCell),
        rows: table.rows.map(row => row.map(restoreCell)),
      };
    },
  },
  renderMarkdown(node, helpers, context) {
    const codec = placeholders(JSON.stringify(node));
    const protect = (child: JSONContent): JSONContent => child.type === 'inlineMath'
      ? { type: 'text', text: codec.protect(`$${child.attrs?.latex}$`), ...(child.marks ? { marks: child.marks } : {}) }
      : { ...child, ...(child.content ? { content: child.content.map(protect) } : {}) };
    return codec.restore(Table.config.renderMarkdown!.call(this, protect(node), helpers, context));
  },
});
