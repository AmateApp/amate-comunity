/** pg gives SSL options in the URL precedence over the client's trusted CA. */
export function databaseConnection(connectionString: string, ca = process.env.DATABASE_SSL_CA) {
  if (!ca) return { connectionString };
  const url = new URL(connectionString);
  if (url.searchParams.get('sslmode') === 'verify-full') url.searchParams.delete('sslmode');
  if ([...url.searchParams.keys()].some(key => key.startsWith('ssl'))) {
    throw new Error('Con DATABASE_SSL_CA, usa sslmode=verify-full y configura TLS solo con ese certificado.');
  }
  return { connectionString: url.href, ssl: { ca, rejectUnauthorized: true } };
}

/** Session advisory locks require a direct PostgreSQL connection or a session pooler. */
export function sessionDatabaseUrl(value: string | undefined): string {
  if (!value || !URL.canParse(value)) throw new Error('Falta una URL válida de conexión a PostgreSQL.');
  const url = new URL(value);
  const supabase = url.hostname.endsWith('.supabase.com') || url.hostname.endsWith('.supabase.co');
  if (url.hostname.includes('-pooler.') || (supabase && url.port === '6543') || url.searchParams.get('pgbouncer') === 'true') {
    throw new Error('Los bloqueos de Amate requieren una conexión PostgreSQL directa o un pooler en modo sesión.');
  }
  return value;
}
