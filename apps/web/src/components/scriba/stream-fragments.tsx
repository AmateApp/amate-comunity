import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import type { ExtraProps } from 'react-markdown';

type Element = NonNullable<ExtraProps['node']>;
export type TextFragment = { start: number; end: number; received: number };
export const fadeDuration = 120;

function arrival(value: string, received: number, offset: number): Element {
  return { type: 'element', tagName: 'span', properties: { 'data-arrival': received, 'data-offset': offset },
    children: [{ type: 'text', value }] };
}

// Work on the parsed Markdown tree. Offsets refer to the original response, so completing
// a link, emphasis delimiter or code fence never gives its earlier text a new arrival time.
export function markTextFragments(source: string, fragments: TextFragment[]) {
  return function transform(tree: Pick<Element, 'children'>) {
    function visit(parent: Pick<Element, 'children' | 'position'>) {
      parent.children = parent.children.flatMap((node): Element['children'] => {
        if (node.type === 'element') visit(node);
        if (node.type !== 'text' || !node.value.trim()) return [node];
        const position = node.position ?? parent.position;
        const start = position?.start.offset, end = position?.end.offset;
        if (start === undefined || end === undefined || end <= fragments[0].start) return [node];
        // Fenced code has a synthetic trailing newline. Escapes/entities can also
        // change the rendered length. Only animate text we can map to its source.
        const raw = source.slice(start, end);
        const value = node.value.replace(/\n$/, '');
        const at = raw.indexOf(value, /^\s*(?:`{3,}|~{3,})[^\n]*\n/.exec(raw)?.[0].length ?? 0);
        let offset = start + at, first = 0;
        if (at < 0) {
          // An entire new leaf may contain decoded entities or normalized code whitespace.
          const whole = fragments.find(f => f.start <= start && f.end >= end);
          if (whole) return [arrival(node.value, whole.received, start)];
          // An older escape can change the length of the leaf. Its unchanged raw suffix
          // still maps the newly appended text precisely.
          let suffix = 0;
          while (suffix < value.length && suffix < raw.length && value.at(-1 - suffix) === raw.at(-1 - suffix)) suffix++;
          if (!suffix) return [node];
          first = value.length - suffix;
          offset = end - value.length;
        }
        const pieces: Element['children'] = [];
        let cursor = 0;
        for (const fragment of fragments) {
          const from = Math.max(first, fragment.start - offset);
          const to = Math.min(value.length, fragment.end - offset);
          if (from >= to) continue;
          if (from > cursor) pieces.push({ type: 'text', value: node.value.slice(cursor, from) });
          pieces.push(arrival(value.slice(from, to), fragment.received, offset + from));
          cursor = to;
        }
        if (!pieces.length) return [node];
        if (cursor < node.value.length) pieces.push({ type: 'text', value: node.value.slice(cursor) });
        return pieces;
      });
    }
    visit(tree);
  };
}

export function FragmentSpan({ node: _node, children, ...props }: ComponentProps<'span'> & ExtraProps & { 'data-arrival'?: number; 'data-offset'?: number }) {
  const span = useRef<HTMLSpanElement>(null);
  const received = props['data-arrival'], offset = props['data-offset'];
  useLayoutEffect(() => {
    if (received === undefined || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const elapsed = performance.now() - received;
    if (elapsed >= fadeDuration) return;
    const animation = span.current?.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: fadeDuration, easing: 'ease-out' });
    if (animation) animation.currentTime = elapsed;
    return () => animation?.cancel();
  }, [received, offset]);
  return <span ref={span} {...props}>{children}</span>;
}
