import { existsSync } from "node:fs";
// All adapters speak the PostgreSQL wire protocol. External credentials are
// loaded separately in the migration job and the unprivileged runtime.
export function databaseUrl(provider, env) {
  if (provider === 'pglite') return 'postgresql://postgres@localhost/postgres?host=/ipc';
  if (provider === 'postgres') {
    const url = new URL('postgresql://db/amate');
    url.hostname = env.DB_HOST || 'db';
    url.port = env.DB_PORT || '5432';
    url.username = encodeURIComponent(env.DB_USER || 'amate_app');
    if (!env.DB_PASSWORD) throw new Error('Missing database password');
    url.password = encodeURIComponent(env.DB_PASSWORD);
    url.pathname = env.DB_NAME || 'amate';
    return url.href;
  }
  if (!['supabase', 'external'].includes(provider)) throw new Error('Unknown database');
  let url;
  try { url = new URL(env.AMATE_REMOTE_URL); } catch { throw new Error('Missing external database URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.password ||
      !url.username || url.pathname.length < 2 || !url.hostname || url.hash ||
      url.hostname.includes('-pooler.') || url.port === '6543' ||
      [...url.searchParams].some(([k,v]) => k !== 'sslmode' || v !== 'verify-full'))
    throw new Error('A direct PostgreSQL URL with certificate verification is required');
  url.searchParams.set('sslmode', 'verify-full');
  if (existsSync('/db-ca/root.pem')) url.searchParams.set('sslrootcert','/db-ca/root.pem');
  return url.href;
}
