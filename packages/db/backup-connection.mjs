// Pipe the owner credentials directly into the isolated pg_dump container.
// No DSN appears in process arguments, the dump, or a temporary file.
import { databaseUrl } from '../../infra/containers/database.mjs';

const provider = process.env.AMATE_DATABASE;
if (!['external', 'supabase'].includes(provider)) throw new Error('Expected a managed database');
const url = new URL(databaseUrl(provider, process.env));
const fields = [url.hostname.replace(/^\[|\]$/g, ''), url.port || '5432',
  url.pathname.slice(1), url.username, url.password].map(decodeURIComponent);
if (fields.some(value => !value || /[\r\n\0]/.test(value))) throw new Error('Invalid database credentials');
process.stdout.write(fields.join('\n') + '\n');
