import type { HighlightSegment } from '@amate/db';
import { documentSchema, jsonDocument, highlightRuns, relativeTextPosition, textPosition, type HighlightMutation, type HighlightRun } from '@amate/editor';
import type * as Y from 'yjs';
import { ServiceError } from './auth';

type Selector = NonNullable<Extract<HighlightMutation, { action: 'create' }>['selector']>;
type Quote = Exclude<Selector, unknown[] | { from: number }>;

function anchor(run: HighlightRun, start: number, end: number): HighlightSegment {
  return {
    blockId: run.blockId, sectionId: run.sectionId, status: 'resolved',
    // Associate both ends inwards. Typing at an edge stays outside the ink.
    start: relativeTextPosition(run.type, start, 1), end: relativeTextPosition(run.type, end, -1),
    exact: run.text.slice(start, end),
    prefix: run.text.slice(Math.max(0, start - 32), start), suffix: run.text.slice(end, end + 32),
  };
}

function matches(runs: HighlightRun[], quote: Quote) {
  const found: HighlightSegment[] = [];
  for (const run of runs) {
    if (quote.blockId && quote.blockId !== run.blockId || quote.sectionId && quote.sectionId !== run.sectionId) continue;
    for (let i = run.text.indexOf(quote.exact); i !== -1; i = run.text.indexOf(quote.exact, i + 1)) {
      const end = i + quote.exact.length;
      if (quote.prefix && !run.text.startsWith(quote.prefix, i - quote.prefix.length) || (quote.prefix?.length ?? 0) > i ||
          quote.suffix && !run.text.startsWith(quote.suffix, end)) continue;
      found.push(anchor(run, i, end));
      if (found.length === 12) return found;
    }
  }
  return found;
}

function sliceRuns(runs: HighlightRun[], from: number, to: number) {
  return runs.flatMap(run => {
    const a = Math.max(0, from - run.from), b = Math.min(run.text.length, to - run.from);
    if (a >= b) return [];
    if (/[\uDC00-\uDFFF]/.test(run.text[a] ?? '') || /[\uDC00-\uDFFF]/.test(run.text[b] ?? ''))
      throw new ServiceError('invalid_input', 'La selección divide un carácter.');
    return [anchor(run, a, b)];
  });
}

export function selectHighlights(doc: Y.Doc, selector: Selector) {
  const runs = highlightRuns(doc);
  let segments: HighlightSegment[];
  if ('from' in selector) {
    if (selector.to <= selector.from || selector.to > documentSchema.nodeFromJSON(jsonDocument(doc)).content.size)
      throw new ServiceError('invalid_input', 'Rango fuera del documento.');
    segments = sliceRuns(runs, selector.from, selector.to);
  } else {
    segments = (Array.isArray(selector) ? selector : [selector]).map(quote => {
      const found = matches(runs, quote);
      if (found.length === 0) throw new ServiceError('quote_not_found', 'No se encontró la cita exacta.', 409);
      if (found.length !== 1) throw new ServiceError('ambiguous_quote', 'Precisa el bloque o el contexto de la cita.', 409,
        found.map(({ blockId, sectionId, prefix, suffix }) => ({ blockId, sectionId, prefix, suffix })));
      return found[0]!;
    });
  }
  if (!segments.some(segment => segment.exact.trim())) throw new ServiceError('invalid_input', 'Selecciona texto para subrayar.');
  if (segments.length > 100 || segments.reduce((n, s) => n + s.exact.length, 0) > 16000)
    throw new ServiceError('too_large', 'Selecciona como máximo 16 000 caracteres y 100 fragmentos.', 413);
  return segments;
}

// Compare live coverage, never quote strings. A selection expressed as
// adjacent quotes, or split by a previous join, still covers one range.
// These coordinates exist only while the document mutex is held.
export function coverageKey(doc: Y.Doc) {
  const positions = new Map(highlightRuns(doc).map(run => [run.type, run.from]));
  return (segments: HighlightSegment[]) => {
    const spans: [number, number][] = [];
    for (const segment of segments) {
      if (segment.status !== 'resolved') continue;
      const start = textPosition(doc, segment.start), end = textPosition(doc, segment.end);
      if (!start || !end || start.type !== end.type || start.index >= end.index) continue;
      const base = positions.get(start.type as Y.XmlText);
      if (base !== undefined) spans.push([base + start.index, base + end.index]);
    }
    const merged: [number, number][] = [];
    for (const span of spans.sort(([a], [b]) => a - b)) {
      const last = merged.at(-1);
      if (!last || last[1] < span[0]) merged.push(span);
      else last[1] = Math.max(last[1], span[1]);
    }
    return JSON.stringify(merged);
  };
}

// A split copies the suffix into another XmlText. A join copies the right
// paragraph into the left. Require a surviving block identity and identical
// text across the boundary before transferring any offsets.
function structural(before: HighlightRun[], after: HighlightRun[], source: HighlightRun, offset: number, length: number) {
  const i = before.indexOf(source);
  const left = before[i - 1], right = before[i + 1];
  const j = after.findIndex(run => run.blockId === source.blockId);
  const first = after[j], second = after[j + 1];
  if (first && second && first.text + second.text === source.text && first.blockId !== second.blockId &&
      !before.some(run => run.blockId === second.blockId) && !after.some(run => run.blockId === first.blockId && run !== first)) {
    const a = Math.min(offset, first.text.length), b = Math.min(offset + length, first.text.length);
    return [...(a < b ? [anchor(first, a, b)] : []), ...(offset + length > b ?
      [anchor(second, Math.max(0, offset - first.text.length), offset + length - first.text.length)] : [])];
  }
  if (first && right && first.text === source.text + right.text && !after.some(run => run.blockId === right.blockId))
    return [anchor(first, offset, offset + length)];
  const joined = left && !first && after.find(run => run.blockId === left.blockId && run.text === left.text + source.text);
  if (joined && left) return [anchor(joined, left.text.length + offset, left.text.length + offset + length)];
}

export function highlightRepair(beforeDoc: Y.Doc, doc: Y.Doc) {
  const before = highlightRuns(beforeDoc), after = highlightRuns(doc);
  const current = new Map(after.map(run => [run.type, run]));
  const previous = new Map(before.map(run => [run.type, run]));
  return (s: HighlightSegment): HighlightSegment[] => {
    const start = textPosition(doc, s.start), end = textPosition(doc, s.end);
    const live = start && end && start.type === end.type ? current.get(start.type as Y.XmlText) : undefined;
    if (s.status === 'resolved') {
      if (!live || live.blockId !== s.blockId || !start || !end || live.text.slice(start.index, end.index) !== s.exact) {
        const old = textPosition(beforeDoc, s.start);
        const source = old && previous.get(old.type as Y.XmlText);
        if (old && source && before.length !== after.length) {
          const carried = structural(before, after, source, old.index, s.exact.length);
          if (carried) return carried;
        }
      }
      if (live && start && end && live.blockId === s.blockId) {
        if (start.index < end.index) return [anchor(live, start.index, end.index)];
        // The old characters were actually deleted. Do not jump to a duplicate.
        return [{ ...s, status: 'detached' }];
      }
    }
    // A replacement may discard the entire block identity. Only consider a
    // new block in the same section, never a surviving copy from elsewhere.
    const sameBlock = after.some(run => run.blockId === s.blockId);
    const candidates = matches(after, sameBlock ? { exact: s.exact, blockId: s.blockId } : { exact: s.exact, sectionId: s.sectionId });
    const only = candidates[0];
    const eligible = sameBlock || (only && !before.some(run => run.blockId === only.blockId) &&
      (s.prefix || s.suffix) && s.status === 'resolved');
    if (eligible && candidates.length === 1 && only && only.prefix.endsWith(s.prefix) && only.suffix.startsWith(s.suffix) &&
        (!live || live.blockId !== s.blockId || s.status === 'resolved')) return [only];
    return [{ ...s, status: candidates.length > 1 ? 'ambiguous' : 'detached' }];
  };
}
