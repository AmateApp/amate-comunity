import { describe, expect, it } from 'vitest';
import { toggleAuthor, visibleKeys, type HighlightItem, type Participant } from '../../components/highlights/filter';
import { inkSlices, inkStyle } from '../../components/highlights/ink';

const people: Participant[] = ['user:a', 'user:b', 'agent:client:a'].map(key => ({
  key, name: key, userId: key.slice(-1), image: null, clientId: null, kind: key.startsWith('user') ? 'human' : 'agent', count: 1,
}));
describe('personal highlight visibility', () => {
  it('supports none, one, many, and a live all selection', () => {
    const before = people.slice(0, 2);
    const one = toggleAuthor([], before, 'user:a');
    expect(one).toEqual(['user:a']);
    expect(toggleAuthor(one, before, 'user:a')).toEqual([]);
    const two = toggleAuthor(one, before, 'user:b');
    expect(visibleKeys(two, people)).toEqual(['user:a', 'user:b']);
    expect(visibleKeys('all', people)).toEqual(['user:a', 'user:b', 'agent:client:a']);
    expect(toggleAuthor('all', people, 'user:a')).toEqual(['user:b', 'agent:client:a']);
  });

  it('splits only at overlap boundaries, retaining every contributor with stable ink', () => {
    const ranges = people.map(({ key }, i) => ({ from: i ? 4 : 1, to: i ? 9 : 6, item: { highlightId: key } as HighlightItem }));
    const slices = inkSlices(ranges);
    expect(slices.map(s => [s.from, s.to, s.marks.length])).toEqual([[1, 4, 1], [4, 6, 3], [6, 9, 2]]);
    const style = () => inkStyle(['#F4DF7A', '#FF0000', '#000000'], 'stable-key');
    expect(style()).toEqual(style());
    expect(style()['--ink-day']).not.toEqual(style()['--ink-night']);
  });
});
