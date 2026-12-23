import type { JSONContent } from '@tiptap/core';
import { serializeMarkdown } from './schema';

interface Block { node: JSONContent; index: number; markdown: string; key: string }

const blocks = (nodes: JSONContent[]): Block[] => nodes.map((node, index) => {
  const markdown = serializeMarkdown({ type: 'doc', content: [node] });
  return { node, index, markdown, key: `${node.type}\n${markdown}` };
});

function similarity(left: string, right: string): number {
  if (!left || !right) return 0;
  const words = (value: string) => new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
  const first = words(left);
  const second = words(right);
  let common = 0;
  for (const word of first) if (second.has(word)) common++;
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  let suffix = 0;
  while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  return Math.max(common / Math.max(first.size, second.size, 1), (prefix + suffix) / Math.max(left.length, right.length));
}

/**
 * Markdown carries no IDs. Match retained content first, including moves, then
 * align replacements between retained anchors. Repeated identical blocks keep
 * separate identities; inserting one never overwrites another block's ID.
 */
export function reconcileBlockIds(previous: JSONContent[], next: JSONContent[], ids: string[]): JSONContent[] {
  const oldBlocks = blocks(previous);
  const newBlocks = blocks(next);
  const matches = new Map<number, number>();
  const used = new Set<number>();
  const group = (items: Block[]) => {
    const result = new Map<string, Block[]>();
    for (const block of items) {
      const values = result.get(block.key) ?? [];
      values.push(block); result.set(block.key, values);
    }
    return result;
  };
  const oldGroups = group(oldBlocks);
  const newGroups = group(newBlocks);
  const match = (oldIndex: number, newIndex: number) => { used.add(oldIndex); matches.set(newIndex, oldIndex); };
  // Unique content provides anchors even when an entire block was moved.
  for (const [key, values] of newGroups) {
    const old = oldGroups.get(key);
    if (old?.length === 1 && values.length === 1) match(old[0]!.index, values[0]!.index);
  }
  const anchors = [...matches].sort(([left], [right]) => left - right);
  const expectedOldIndex = (index: number) => {
    let before: [number, number] | undefined;
    let after: [number, number] | undefined;
    for (const anchor of anchors) {
      if (anchor[0] < index) before = anchor;
      else { after = anchor; break; }
    }
    if (before && after && before[1] < after[1]) return before[1] + (index - before[0]) * (after[1] - before[1]) / (after[0] - before[0]);
    return before ? index + before[1] - before[0] : after ? index + after[1] - after[0] : index;
  };
  for (const [key, values] of newGroups) {
    const old = oldGroups.get(key);
    if (!old || old.length === 1 && values.length === 1) continue;
    if (old.length === values.length) {
      values.forEach((block, index) => match(old[index]!.index, block.index));
      continue;
    }
    // Unequal duplicate counts usually mean one copy was inserted, edited, or
    // removed. Choose the closest retained occurrence instead of shifting all IDs.
    const available = [...old];
    for (const block of values) {
      if (!available.length) break;
      const expected = expectedOldIndex(block.index);
      let best = 0;
      // Bound adversarial all-identical imports; ordered matching remains stable.
      if (available.length <= 512) {
        for (let index = 1; index < available.length; index++) {
          if (Math.abs(available[index]!.index - expected) < Math.abs(available[best]!.index - expected)) best = index;
        }
      }
      match(available.splice(best, 1)[0]!.index, block.index);
    }
  }
  const pair = (old: Block[], current: Block[]) => {
    if (old.length === current.length) {
      current.forEach((block, index) => match(old[index]!.index, block.index));
    } else if (old.length * current.length <= 65536) {
      const candidates = old.flatMap(before => current.map(after => ({ before, after, score: similarity(before.markdown, after.markdown) })))
        .filter(candidate => candidate.score >= 0.2).sort((left, right) => right.score - left.score || left.after.index - right.after.index || left.before.index - right.before.index);
      for (const candidate of candidates) {
        if (!used.has(candidate.before.index) && !matches.has(candidate.after.index)) match(candidate.before.index, candidate.after.index);
      }
    }
  };
  // Increasing anchors define safe replacement ranges. Moved matches remain
  // claimed globally, so they cannot be mistaken for an edited neighbouring block.
  let oldStart = 0;
  let newStart = 0;
  for (const [newIndex, oldIndex] of [...matches].sort(([left], [right]) => left - right)) {
    if (oldIndex < oldStart) continue;
    pair(oldBlocks.slice(oldStart, oldIndex).filter(block => !used.has(block.index)), newBlocks.slice(newStart, newIndex).filter(block => !matches.has(block.index)));
    oldStart = oldIndex + 1; newStart = newIndex + 1;
  }
  pair(oldBlocks.filter(block => !used.has(block.index)), newBlocks.filter(block => !matches.has(block.index)));
  return next.map((node, index) => {
    const oldIndex = matches.get(index);
    if (oldIndex === undefined) return node;
    const old = previous[oldIndex]!;
    const attrs: Record<string, unknown> = { ...node.attrs, blockId: ids[oldIndex] ?? old.attrs?.blockId ?? node.attrs?.blockId };
    if (node.type === 'heading' && old.type === 'heading' && old.attrs?.sectionId) attrs.sectionId = old.attrs.sectionId;
    if (node.type === 'image' && old.type === 'image' && node.attrs?.src === old.attrs?.src) {
      attrs.width = old.attrs?.width ?? null; attrs.height = old.attrs?.height ?? null;
      attrs.align ??= old.attrs?.align ?? null;
    }
    // Preserve attributes with no Markdown syntax (image dimensions, link
    // targets, etc.) when the requested content is unchanged.
    return oldBlocks[oldIndex]!.key === newBlocks[index]!.key
      ? { ...old, attrs: { ...old.attrs, blockId: attrs.blockId } }
      : { ...node, attrs };
  });
}
