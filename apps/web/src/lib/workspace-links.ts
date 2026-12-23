export function agentsPath(workspaceId: string) {
  return '/app?view=settings&workspace=' + encodeURIComponent(workspaceId) + '&tab=agents';
}

export const scribaMemoryPages = [
  { entry: 'guide', title: 'Cómo funciona la memoria' },
  { entry: 'notes', title: 'Mis recuerdos' },
] as const;
export type ScribaMemoryEntry = 'folder' | (typeof scribaMemoryPages)[number]['entry'];

/** The private folder has a system label, even in workspaces created under an earlier name. */
export function withMemoryFolderTitle<T extends { scribaMemoryEntry?: ScribaMemoryEntry | null; title: string }>(node: T, title: string): T {
  return node.scribaMemoryEntry === 'folder' && node.title !== title ? { ...node, title } : node;
}

export function scribaMemoryPath(workspaceId: string, entry: ScribaMemoryEntry = 'folder') {
  return '/app?view=scriba-memory&workspace=' + encodeURIComponent(workspaceId) + '&entry=' + entry;
}

export function scribaPath(workspaceId: string) {
  return '/app?view=settings&workspace=' + encodeURIComponent(workspaceId) + '&tab=scriba';
}

export function planPath(workspaceId: string) {
  return '/app?view=settings&workspace=' + encodeURIComponent(workspaceId) + '&tab=plan';
}

export function myTasksPath(workspaceId: string) {
  return '/app?' + new URLSearchParams({ workspace: workspaceId, view: 'tasks' });
}

export function taskSettingsPath(workspaceId: string) {
  return '/app?' + new URLSearchParams({ workspace: workspaceId, view: 'settings', tab: 'tasks' });
}

export function pagePath(workspaceId: string, documentId: string) {
  return '/app?' + new URLSearchParams({ workspace: workspaceId, document: documentId });
}

export function temporalEventPath(workspace: string, document: string, temporalEvent: string, validAt: string, knownAt: string) {
  return '/app?' + new URLSearchParams({ workspace, document, temporalEvent, validAt, knownAt });
}
