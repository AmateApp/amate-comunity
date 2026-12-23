import type { DocumentSummary } from "./types";

// The API returns creation order, also used by the sidebar within each kind.
// Open a document in the first project, never the project's folder listing.
export function startPage(documents: DocumentSummary[]) {
  const workspaceDocuments = documents.filter(item => !item.scribaMemoryEntry);
  const ids = new Set(workspaceDocuments.map(item => item.id));
  const children = new Map<string | null, DocumentSummary[]>();
  for (const item of workspaceDocuments) {
    const parent = item.parentId && ids.has(item.parentId) ? item.parentId : null;
    const siblings = children.get(parent) || [];
    siblings.push(item);
    children.set(parent, siblings);
  }
  const visited = new Set<string>();
  function firstDocument(folder: DocumentSummary): DocumentSummary | undefined {
    if (visited.has(folder.id)) return;
    visited.add(folder.id);
    const items = children.get(folder.id) || [];
    // The project's own pages take precedence over guides in subfolders.
    const page = items.find(item => item.kind === "page");
    if (page) return page;
    for (const child of items) {
      const nested = firstDocument(child);
      if (nested) return nested;
    }
  }
  const roots = children.get(null) || [];
  for (const folder of roots.filter(item => item.kind === "folder")) {
    const page = firstDocument(folder);
    if (page) return page;
  }
  // Empty projects do not hide standalone documents; empty spaces keep onboarding.
  return roots.find(item => item.kind === "page");
}
