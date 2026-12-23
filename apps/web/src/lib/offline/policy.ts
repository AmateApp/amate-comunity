import type { DocumentSummary } from '@/components/workspace/types';

/** The permission-filtered tree is the only source of descendants; never infer hidden ancestors. */
export function downloadNodes(nodes: DocumentSummary[], target: DocumentSummary): DocumentSummary[] {
  if (target.kind === 'page') return [target];
  const children = new Map<string, DocumentSummary[]>();
  for (const node of nodes) if (node.parentId) { const siblings = children.get(node.parentId) ?? []; siblings.push(node); children.set(node.parentId, siblings); }
  const selected: DocumentSummary[] = [];
  const visited = new Set<string>();
  function visit(node: DocumentSummary) { if (visited.has(node.id)) return; visited.add(node.id); selected.push(node); for (const child of children.get(node.id) ?? []) visit(child); }
  visit(target); return selected;
}
