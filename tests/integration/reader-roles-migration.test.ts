import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('upgrades existing reader memberships and pending invitations without changing their permissions', async () => {
  const database = new PGlite();
  try {
    const migrations = (await readdir('packages/db/migrations')).filter(file => file.endsWith('.sql')).sort();
    const upgrade = migrations.find(file => file.startsWith('0007_'))!;
    for (const file of migrations.filter(file => file < upgrade)) await database.exec(await readFile(`packages/db/migrations/${file}`, 'utf8'));
    await database.exec(`
      INSERT INTO "user" (id,name,email) VALUES ('owner','Owner','owner@example.test'), ('reader','Reader','reader@example.test');
      INSERT INTO workspaces (id,name,created_by) VALUES ('space','Space','owner');
      INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ('space','owner','admin'), ('space','reader','reader');
      INSERT INTO workspace_invitations (id,workspace_id,email,role,invited_by,token_hash,expires_at)
        VALUES ('old-invite','space','pending@example.test','reader','owner','old-token',now()+interval '7 days');
    `);
    await database.exec(await readFile(`packages/db/migrations/${upgrade}`, 'utf8'));
    expect((await database.query("SELECT role FROM workspace_members WHERE user_id='reader'")).rows).toEqual([{ role: 'reader' }]);
    expect((await database.query("SELECT role FROM workspace_invitations WHERE id='old-invite'")).rows).toEqual([{ role: 'reader' }]);
    await database.exec(`INSERT INTO workspace_invitations (id,workspace_id,email,role,invited_by,token_hash,expires_at)
      VALUES ('basic-invite','space','basic@example.test','viewer','owner','basic-token',now()+interval '7 days');`);
    expect((await database.query("SELECT role FROM workspace_invitations WHERE id='basic-invite'")).rows).toEqual([{ role: 'viewer' }]);
    await expect(database.exec(`UPDATE workspace_invitations SET role='unknown' WHERE id='basic-invite'`)).rejects.toThrow();
  } finally { await database.close(); }
}, 30_000);
