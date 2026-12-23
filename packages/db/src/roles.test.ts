import { describe, expect, it } from 'vitest';
import { effectiveRoles, hasRole, strongerRole, workspaceRoles, type Role } from './roles';

describe('workspace role permissions', () => {
  it.each<[Role, Role[]]>([
    ['viewer', ['viewer']],
    ['reader', ['viewer', 'reader']],
    ['editor', ['viewer', 'reader', 'editor']],
    ['admin', ['viewer', 'reader', 'editor', 'admin']],
  ])('%s has exactly its allowed capabilities', (role, allowed) => {
    expect(workspaceRoles.filter(required => hasRole(role, required))).toEqual(expect.arrayContaining(allowed));
    expect(workspaceRoles.filter(required => hasRole(role, required))).toHaveLength(allowed.length);
  });

  it('denies missing, unknown and inherited property names', () => {
    for (const role of [undefined, '', 'owner', 'toString', '__proto__']) {
      for (const required of workspaceRoles) expect(hasRole(role, required)).toBe(false);
    }
  });
});

describe('roles inherited through the tree', () => {
  const nodes = [
    { id: 'folder', parentId: null }, { id: 'child', parentId: 'folder' }, { id: 'grandchild', parentId: 'child' },
    { id: 'other', parentId: null }, { id: 'orphan', parentId: 'missing' },
  ];
  it('keeps the stronger role and never lets an absent one win', () => {
    expect(strongerRole('viewer', 'editor')).toBe('editor');
    expect(strongerRole('admin', 'viewer')).toBe('admin');
    expect(strongerRole(undefined, 'reader')).toBe('reader');
    expect(strongerRole(undefined, undefined)).toBeUndefined();
  });
  it('gives a guest only the shared subtree', () => {
    const roles = effectiveRoles(nodes, undefined, new Map<string, Role>([['child', 'reader']]));
    expect([...roles]).toEqual([['child', 'reader'], ['grandchild', 'reader']]);
  });
  it('raises a member inside a share and never lowers the membership role', () => {
    const raised = effectiveRoles(nodes, 'viewer', new Map<string, Role>([['folder', 'editor']]));
    expect(Object.fromEntries(raised)).toEqual({ folder: 'editor', child: 'editor', grandchild: 'editor', other: 'viewer', orphan: 'viewer' });
    const kept = effectiveRoles(nodes, 'admin', new Map<string, Role>([['folder', 'viewer']]));
    expect(new Set(kept.values())).toEqual(new Set(['admin']));
  });
  it('terminates on a cycle without granting anything beyond the membership', () => {
    const cycle = [{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }];
    expect(effectiveRoles(cycle, undefined, new Map()).size).toBe(0);
    expect([...effectiveRoles(cycle, 'reader', new Map()).values()]).toEqual(['reader', 'reader']);
  });
});
