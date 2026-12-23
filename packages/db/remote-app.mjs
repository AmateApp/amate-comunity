import { databaseUrl } from '../../infra/containers/database.mjs';
// stdout goes only to an operator-owned file with mode 0600.
const url = new URL(databaseUrl(process.env.AMATE_DATABASE, process.env));
const suffix = decodeURIComponent(url.username).match(/\.[a-z0-9]+$/i)?.[0] ?? '';
url.username = 'amate_app' + suffix;
url.password = process.env.APP_DB_PASSWORD;
const { Client } = await import('pg');
const probe = new Client({ connectionString: url.href, connectionTimeoutMillis: 10000 });
try {
  await probe.connect();
  await probe.query('select id from workspaces limit 0');
} finally { await probe.end(); }
url.searchParams.delete('sslrootcert');
process.stdout.write("AMATE_REMOTE_URL='" + url.href + "'\n");
