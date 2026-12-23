// Keep `reader` for existing memberships and invitations (Advanced reader).
export const workspaceRoles = ['admin', 'editor', 'reader', 'viewer'] as const;
export type Role = typeof workspaceRoles[number];
/** Roles that can be granted on a single page or folder; administration stays with the workspace. */
export const shareRoles = ['editor', 'reader', 'viewer'] as const;
export type ShareRole = typeof shareRoles[number];

const rank: Record<Role, number> = { viewer: 0, reader: 1, editor: 2, admin: 3 };

export function hasRole(role: string | undefined, required: Role): boolean {
  return role !== undefined && Object.hasOwn(rank, role) && rank[role as Role] >= rank[required];
}

/** The stronger of two roles; an absent role never wins. */
export function strongerRole(a: Role | undefined, b: Role | undefined): Role | undefined {
  if (!a) return b;
  if (!b) return a;
  return rank[b] > rank[a] ? b : a;
}

/**
 * Effective role of every reachable node of one workspace tree: the membership
 * role everywhere, raised by shares on the node itself or on any ancestor.
 * Nodes without a role are absent from the result.
 */
export function effectiveRoles(nodes: readonly { id: string; parentId: string | null }[], memberRole: Role | undefined, shares: ReadonlyMap<string, Role>): Map<string, Role> {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const roles = new Map<string, Role | undefined>();
  const resolve = (id: string, path: Set<string>): Role | undefined => {
    if (roles.has(id)) return roles.get(id);
    const node = byId.get(id);
    if (!node || path.has(id)) return memberRole;
    path.add(id);
    const inherited = node.parentId ? resolve(node.parentId, path) : memberRole;
    const role = strongerRole(inherited, shares.get(id));
    roles.set(id, role);
    return role;
  };
  const result = new Map<string, Role>();
  for (const node of nodes) { const role = resolve(node.id, new Set()); if (role) result.set(node.id, role); }
  return result;
}
