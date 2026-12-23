import type { Destination } from './site-access';

export type PublishedItem = {
  id: string; parentId: string | null; title: string; kind: 'page' | 'folder'; excerpt: string;
  rootId: string | null; version: number | null; pending: boolean; excluded: boolean; fixedPrivate: boolean; stamp: string;
};
export type SiteSummary = {
  target: Destination; revision: string | null; enabled: boolean; name: string; description: string;
  logo: string | null; home: string | null; comments: boolean; indexing: boolean; protected: boolean;
  items: PublishedItem[]; url: string; otherSites: number;
};
export function reviewGroup(items: PublishedItem[], id: string) {
  const children = new Map<string, PublishedItem[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const group = children.get(item.parentId) ?? [];
    group.push(item);
    children.set(item.parentId, group);
  }
  const selected = items.filter(item => item.id === id);
  const excluded: PublishedItem[] = [];
  for (const parent of selected) {
    for (const child of children.get(parent.id) ?? []) {
      if (child.excluded || child.rootId) excluded.push(child);
      else selected.push(child);
    }
  }
  return { selected, excluded };
}
