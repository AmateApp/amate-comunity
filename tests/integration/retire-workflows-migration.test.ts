import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('removes channel data while preserving pages, private memory, metering and existing document grants', async () => {
  const db = new PGlite();
  const directory = 'packages/db/migrations';
  const upgrade = '0036_retire_workflows_and_channels.sql';
  try {
    for (const file of (await readdir(directory)).filter(name => name.endsWith('.sql') && name < upgrade).sort())
      await db.exec(await readFile(directory + '/' + file, 'utf8'));
    await db.exec(`
      INSERT INTO "user" (id, name, email) VALUES ('member','Member','member@example.test');
      INSERT INTO workspaces (id, name, created_by) VALUES ('space','Space','member');
      INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('space','member','admin');
      INSERT INTO documents (id, workspace_id, title, created_by, incident_only, publication, scriba_memory_owner, scriba_memory_entry) VALUES
        ('page','space','Guide','member',false,'public',null,null),
        ('ticket','space','Report','member',true,'private',null,null),
        ('notes','space','My notes','member',true,'private','member','notes');
      INSERT INTO support_workflows (id, workspace_id, name, graph) VALUES ('flow','space','Flow','{}');
      INSERT INTO support_agents (workspace_id, name, enabled, phone_id) VALUES ('space','Desk',true,'number');
      INSERT INTO support_mailboxes (id, workspace_id, address, inbox_key, credentials, known_uids)
        VALUES ('mail','space','intake@example.test','inbox','fixture-credentials','{}');
      INSERT INTO support_slack_installations (id, workspace_id, team_id, team_name, app_id, bot_user_id, credentials, scopes)
        VALUES ('slack','space','team','Team','app','bot','fixture-credentials','{}');
      INSERT INTO support_conversations (id, workspace_id, workflow_id, channel, visitor, last_message_at)
        VALUES ('thread','space','flow','web','visitor',now());
      INSERT INTO support_turns (id, workspace_id, channel, visitor, request_key, question, state, model, customer, charge_micros, reserved_micros) VALUES
        ('old','space','web','visitor','old','Private message','working','model','paid',25,50),
        ('unused','space','web','visitor','unused','Another message','done','model',null,0,0),
        ('current','space','scriba','member','current','','working','model','paid',15,30);
      INSERT INTO oauth_client (id,client_id,redirect_uris,scopes,client_credentials_scopes)
        VALUES ('client','mcp','{}',ARRAY['documents:read','workflows:write'],ARRAY['workflows:publish']);
      INSERT INTO oauth_consent (id,user_id,client_id,scopes,created_at,updated_at) VALUES
        ('grant','member','mcp',ARRAY['documents:read','workflows:write','offline_access'],now(),now());
      INSERT INTO oauth_access_token (id,token,client_id,scopes,created_at,expires_at) VALUES
        ('access','access-fixture','mcp',ARRAY['documents:read','workflows:publish'],now(),now() + interval '5 minutes');
      INSERT INTO oauth_refresh_token (id,token,client_id,user_id,scopes,created_at,expires_at) VALUES
        ('refresh','refresh-fixture','mcp','member',ARRAY['workflows:write'],now(),now() + interval '1 day');
      INSERT INTO oauth_resource (id,identifier,name,allowed_scopes) VALUES
        ('resource','https://example.test/mcp','MCP',ARRAY['documents:write','workflows:publish']);
    `);
    await db.exec(await readFile(directory + '/' + upgrade, 'utf8'));
    expect((await db.query("SELECT id FROM documents ORDER BY id")).rows).toEqual([{ id: 'notes' }, { id: 'page' }]);
    expect((await db.query("SELECT document_id FROM support_public_tree('space') WHERE visible")).rows).toEqual([{ document_id: 'page' }]);
    const remaining = await db.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND left(tablename,8) = 'support_' ORDER BY tablename");
    expect(remaining.rows.map(row => row.tablename)).toEqual([
      'support_billing', 'support_closures', 'support_markets', 'support_plans', 'support_policy', 'support_storage',
    ]);
    expect((await db.query('SELECT id, state, charge_micros::int AS charge, reserved_micros::int AS reserved FROM ai_usage ORDER BY id')).rows).toEqual([
      { id: 'current', state: 'working', charge: 15, reserved: 30 }, { id: 'old', state: 'failed', charge: 25, reserved: 0 },
    ]);
    expect((await db.query('SELECT scopes FROM oauth_consent')).rows).toEqual([{ scopes: ['documents:read', 'offline_access'] }]);
    expect((await db.query('SELECT scopes, client_credentials_scopes FROM oauth_client')).rows).toEqual([{ scopes: ['documents:read'], client_credentials_scopes: [] }]);
    expect((await db.query('SELECT scopes FROM oauth_access_token')).rows).toEqual([{ scopes: ['documents:read'] }]);
    expect((await db.query('SELECT scopes FROM oauth_refresh_token')).rows).toEqual([{ scopes: [] }]);
    expect((await db.query('SELECT allowed_scopes FROM oauth_resource')).rows).toEqual([{ allowed_scopes: ['documents:write'] }]);
  } finally {
    await db.close();
  }
}, 30_000);
