// Run inside the owner-only migration job, never in web. Amate is stopped
// during cutover. The source stays intact even if the destination fails.
import pg from 'pg';
import { createHash } from 'node:crypto';
import { databaseUrl } from '../../infra/containers/database.mjs';

const target = process.env.TARGET;
const client = provider => new pg.Client({ connectionString: databaseUrl(provider, process.env), connectionTimeoutMillis: 12000 });
const source = client(process.env.AMATE_DATABASE);
const dest = client(target);
const quote = name => '"' + name.replaceAll('"', '""') + '"';
const list = async (db, sql) => (await db.query(sql)).rows;
const tables = "select tablename as name from pg_tables where schemaname='public' order by tablename collate \"C\"";
const revisions = 'select hash,created_at from drizzle.__drizzle_migrations order by id';
const fingerprint = async (db, table) => {
  const hash = createHash('sha256');
  await db.query(`declare verification cursor for select encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex') collate "C" as digest
    from public.${table} t order by 1`);
  let count = 0;
  while (true) {
    const rows = await list(db, 'fetch 500 from verification');
    if (!rows.length) break;
    for (const row of rows) hash.update(row.digest);
    count += rows.length;
  }
  await db.query('close verification');
  return count + ':' + hash.digest('hex');
};

async function copy() {
  await source.query('begin isolation level repeatable read read only');
  await dest.query('begin');
  for (const db of [source, dest]) await db.query("set local time zone 'UTC'; set local datestyle='ISO, YMD'; set local bytea_output='hex'");
  const names = await list(source, tables);
  // Upgrades from the hosted edition may contain a private archive. A new
  // schema has no archived rows. Retain them without granting runtime access.
  if (names.some(({ name }) => name === 'legacy_commerce')) {
    await dest.query('create table if not exists public.legacy_commerce (kind text, record jsonb)');
    await dest.query(`do $$ begin if exists (select from pg_roles where rolname = 'amate_app') then
      revoke all on public.legacy_commerce from amate_app; end if; end $$`);
  }
  if (JSON.stringify(names) !== JSON.stringify(await list(dest, tables)) ||
      JSON.stringify(await list(source, revisions)) !== JSON.stringify(await list(dest, revisions)))
    throw new Error('Schema mismatch');
  const refs = await list(dest, `select conrelid::regclass::text as rel, conname from pg_constraint
      where contype='f' and connamespace='public'::regnamespace and not condeferrable`);
  for (const {rel, conname} of refs)
    await dest.query(`alter table ${rel} alter constraint ${quote(conname)} deferrable`);
  await dest.query('set constraints all deferred');
  // Suppress derived ledgers while copying their canonical stored values.
  for (const {name} of names) await dest.query(`alter table public.${quote(name)} disable trigger user`);
  await dest.query('truncate ' + names.map(({name}) => 'public.' + quote(name)).join(','));
  for (const {name} of names) {
    const table = quote(name);
    await source.query(`declare batch cursor for select row_to_json(t)::text as body from public.${table} t`);
    while (true) {
      const rows = await list(source, 'fetch 24 from batch');
      if (!rows.length) break;
      // Keep integers and binary data out of JavaScript's number conversion.
      await dest.query(`insert into public.${table} select * from json_populate_recordset(null::public.${table}, $1::json)`,
        ['[' + rows.map(r => r.body).join(',') + ']']);
    }
    await source.query('close batch');
    if (await fingerprint(source, table) !== await fingerprint(dest, table)) throw new Error('Verification failed');
  }
  await dest.query('set constraints all immediate');
  for (const {rel, conname} of refs)
    await dest.query(`alter table ${rel} alter constraint ${quote(conname)} not deferrable`);
  for (const {name} of names) await dest.query(`alter table public.${quote(name)} enable trigger user`);
  for (const {name} of await list(source, "select sequencename as name from pg_sequences where schemaname='public'")) {
    const [seq] = await list(source, 'select last_value, is_called from public.' + quote(name));
    await dest.query('select setval($1::regclass, $2, $3)', ['public.' + quote(name), seq.last_value, seq.is_called]);
  }
  await dest.query('commit');
  console.log('Verified ' + names.length + ' tables.');
}
try {
  await dest.connect();
  if (process.argv.includes('--preflight')) {
    if ((await list(dest, tables)).length || (await list(dest, "select 1 from pg_namespace where nspname='drizzle'")).length)
      throw new Error('Target must be empty');
    if (target === 'supabase' || target === 'external') {
      if ((await list(dest, "select 1 from pg_roles where rolname='amate_app'")).length)
        throw new Error('Use a dedicated PostgreSQL installation');
      if (target === 'supabase' && !(await list(dest, "select 1 from pg_roles where rolname='supabase_admin'")).length)
        throw new Error('Expected a dedicated Supabase project');
    }
  } else {
    await source.connect();
    await copy();
  }
} catch (error) {
  console.error('Database transfer stopped.', error.code ?? (['Schema mismatch','Verification failed','Target must be empty','Use a dedicated PostgreSQL installation','Expected a dedicated Supabase project'].includes(error.message) ? error.message : 'Check the database credentials and connection.'));
  process.exitCode = 1;
} finally {
  await Promise.allSettled([dest.end(), source.end()]);
}
