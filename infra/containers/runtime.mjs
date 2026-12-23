import { databaseUrl } from './database.mjs';
// Loaded before the application imports its database or Redis client.
const env = process.env;
if (!env.COLLABORATION_PUBLIC_URL && env.BETTER_AUTH_URL) {
  const socket = new URL('/collab', env.BETTER_AUTH_URL);
  socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
  env.COLLABORATION_PUBLIC_URL = socket.href;
}
if (env.DB_HOST) {
  env.DATABASE_URL = databaseUrl(env.AMATE_DATABASE || 'postgres', env);
  env.DATABASE_DIRECT_URL = env.DATABASE_URL;
}
if (env.REDIS_HOST) {
  const url = new URL(env.REDIS_TLS === 'true' ? 'rediss://localhost' : 'redis://localhost');
  url.hostname = env.REDIS_HOST;
  url.port = env.REDIS_PORT || '6379';
  if (!env.REDIS_PASSWORD) throw new Error('REDIS_PASSWORD is required');
  url.password = encodeURIComponent(env.REDIS_PASSWORD);
  env.REDIS_URL = url.href;
}
