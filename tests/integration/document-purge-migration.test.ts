import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';

it('queues and recounts pre-existing purges exactly once, including workspaces now above their plan', async () => {
  const db = new PGlite();
  try {
    const dir = 'packages/db/migrations/';
    const upgrade = '0057_document_asset_cleanup.sql';
    for (const name of (await readdir(dir)).filter(name => name.endsWith('.sql') && name < upgrade).sort()) {
      await db.exec(await readFile(dir + name, 'utf8'));
    }
    await db.exec(`
      insert into "user"(id,name,email) values ('owner','Owner','owner@example.test');
      insert into workspaces(id,name,created_by) values ('w','Espacio','owner');
      insert into documents(id,workspace_id,created_by,title,search_text,asset_bytes)
        values ('keep','w','owner','a','b',5), ('old','w','owner','Título','Contenido histórico',90);
      update documents set deleted_at = now(), purged_at = now() where id = 'old';
      insert into document_snapshots(id,document_id,state,revision,markdown) values ('history','old','x','1','Contenido histórico');
      insert into knowledge_documents(document_id,workspace_id,engine_version,source_updated_at,content_hash,summary)
        values ('old','w',1,now(),'hash','Resumen histórico');
      insert into document_tasks(id,document_id,detail_document_id,title,creator_key,fingerprint) values
        ('instruction','old',null,'Tarea antigua','owner','first'), ('outside','keep','old','Tarea activa','owner','second');
      insert into notifications(id,recipient_key,recipient_kind,user_id,document_id,kind,task_id)
        values ('notice','owner','human','owner','old','task_reminder','instruction');
      insert into notification_emails(notification_id) values ('notice');
      insert into operations(id,user_id,document_id,kind,fingerprint,result)
        values ('receipt','owner','old','purge','fingerprint','{"success":true}'), ('edit','owner','old','edit','fingerprint','{"markdown":"histórico"}');
      update support_plans set storage_bytes = 10 where id = 'free';
    `);
    const usage = async () => (await db.query<{ n: number }>('select used_bytes::int as n from support_storage')).rows[0].n;
    expect(await usage()).toBe(7);
    const sql = await readFile(dir + upgrade, 'utf8');
    await db.exec(sql);
    const backfill = sql.slice(sql.lastIndexOf('UPDATE documents SET purged_at = purged_at'));
    await db.exec(backfill);
    expect(await usage()).toBe(97);
    expect((await db.query('select document_id from asset_cleanup_jobs')).rows).toEqual([{ document_id: 'old' }]);
    expect((await db.query('select title,search_text from documents where id=\'old\'')).rows).toEqual([{ title: '', search_text: '' }]);
    expect((await db.query('select id from document_snapshots')).rows).toEqual([]);
    expect((await db.query('select summary from knowledge_documents')).rows).toEqual([]);
    expect((await db.query('select notification_id from notification_emails')).rows).toEqual([]);
    expect((await db.query('select id,detail_document_id,revision from document_tasks')).rows).toEqual([{ id: 'outside', detail_document_id: null, revision: 1 }]);
    expect((await db.query('select result from operations order by id')).rows).toEqual([{ result: '{}' }, { result: '{"success":true}' }]);
    expect((await db.query("select search_text from documents where id = 'keep'")).rows).toEqual([{ search_text: 'b' }]);
    await expect(db.exec("update documents set asset_bytes = 6 where id = 'keep'")).rejects.toMatchObject({ code: 'P4001' });
    await db.exec("update documents set asset_bytes = 4 where id = 'keep'");
    expect(await usage()).toBe(96);
  } finally { await db.close(); }
}, 30000);
