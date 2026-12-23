import { Extension } from '@tiptap/react';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { highlightRuns, textPosition } from '@amate/editor';
import type * as Y from 'yjs';
import type { HighlightItem } from './filter';

export type InkRange = { from: number; to: number; item: HighlightItem };
export const inkKey = new PluginKey<DecorationSet>('amateInk');

export function resolveInk(document: Y.Doc, items: HighlightItem[]): InkRange[] {
  if (!items.length) return [];
  const runs = new Map(highlightRuns(document).map(run => [run.type, run]));
  return items.flatMap(item => item.segments.flatMap(({ start, end }) => {
    if (!start || !end) return [];
    const a = textPosition(document, start), b = textPosition(document, end);
    const run = a && runs.get(a.type as Y.XmlText);
    if (!run || !a || !b || a.type !== b.type || a.index >= b.index) return [];
    return [{ from: run.from + a.index, to: run.from + b.index, item }];
  }));
}

// A single pigment layer for any overlap. The two thin edges use the next
// contributions. No measurement, inline widget, padding or font changes.
function stroke(colors: string[], seed: number, dark: boolean) {
  const hex = colors[0]!;
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const luma = rgb[0] * .213 + rgb[1] * .715 + rgb[2] * .072;
  const alpha = dark ? .31 : .66;
  const pigment = rgb.map(v => Math.round(dark ? v * .7 + 70 : luma < 90 ? v * .65 + 110 : luma > 240 ? v * .77 : v));
  const d = seed % 4;
  const extra = colors.slice(1, 3).map((color, i) =>
    `<path d="M1 ${92 - 9*i} Q46 ${90 - 9*i} 99 ${93 - 9*i}" fill="none" stroke="${color}" stroke-opacity=".88" stroke-width="6"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" preserveAspectRatio="none"><path fill="rgb(${pigment.join(',')})" opacity="${alpha}" d="M.65 12 Q.8 5 2 ${5+d} Q28 ${2+d} 49 6 T98.9 ${4+d} Q100 6 99.95 14 L99.25 88 Q99 96 98 94 L71 ${95-d} Q54 92 33 96 L1 94 Q0 95 0 85Z"/>${extra}</svg>`;
  return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
}

export function inkStyle(colors: string[], id: string) {
  const seed = Array.from(id).reduce((n, c) => n + c.charCodeAt(0), 0);
  return { '--ink-day': stroke(colors, seed, false), '--ink-night': stroke(colors, seed, true) };
}

export function inkSlices(ranges: InkRange[]) {
  const events = ranges.flatMap(range => [{ pos: range.from, add: true, range }, { pos: range.to, add: false, range }])
    .sort((a, b) => a.pos - b.pos);
  const active = new Set<InkRange>();
  const slices: { from: number; to: number; marks: HighlightItem[] }[] = [];
  let from = 0;
  for (const { pos, add, range } of events) {
    if (pos > from && active.size) slices.push({ from, to: pos,
      marks: [...new Map([...active].map(r => [r.item.highlightId, r.item])).values()] });
    if (add) active.add(range); else active.delete(range);
    from = pos;
  }
  return slices;
}

export const InkExtension = Extension.create({
  name: 'amateInk',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: inkKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, previous) {
          const ranges = tr.getMeta(inkKey) as InkRange[] | undefined;
          if (!ranges) return tr.docChanged ? previous.map(tr.mapping, tr.doc) : previous;
          const decorations = inkSlices(ranges).flatMap(({ from, to, marks }) => {
            if (to > tr.doc.content.size) return [];
            const style = inkStyle(marks.map(m => m.color), marks[0].highlightId);
            return [Decoration.inline(from, to, {
              class: 'amate-ink', style: Object.entries(style).map(([k, v]) => k + ':' + v).join(';'),
              'data-ink': marks.map(m => m.highlightId).join(' '),
              ...(marks.length > 3 && { 'data-ink-count': String(marks.length) }),
            }, { marks })];
          });
          return DecorationSet.create(tr.doc, decorations);
        },
      },
      props: { decorations: state => inkKey.getState(state) },
    })];
  },
});

export function marksAt(state: EditorState) {
  const { from, to, empty } = state.selection;
  const spans = inkKey.getState(state)?.find(from, to) ?? [];
  const matches = spans.filter(span => empty || span.from < to && span.to > from);
  return [...new Map(matches.flatMap(span => (span.spec.marks as HighlightItem[]).map(m => [m.highlightId, m] as const))).values()];
}
