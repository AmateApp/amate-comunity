import { hasRole, type Role } from '@amate/db/roles';

export const sidebarShortcuts = ['search', 'all', 'tasks', 'notifications', 'members', 'downloads', 'memory', 'import', 'trash'] as const;
export type SidebarShortcut = typeof sidebarShortcuts[number];
export const sidebarItems = ['welcome', ...sidebarShortcuts] as const;
export type SidebarItem = typeof sidebarItems[number];
export const defaultSidebarItems: ReadonlySet<SidebarItem> = new Set(['search', 'welcome', 'memory', 'tasks', 'notifications']);
export type DocumentVisibility = 'workspace' | 'shared' | 'public' | 'published' | 'private';

/** An absent membership represents a guest with access to a shared subtree. */
export function availableSidebarShortcuts(memberRole?: Role) {
  return sidebarShortcuts.filter(key => {
    if (key === 'members') return memberRole === 'admin';
    if (key === 'memory') return Boolean(memberRole);
    if (key === 'import' || key === 'trash') return hasRole(memberRole, 'editor');
    return true;
  });
}
