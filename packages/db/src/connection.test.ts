import { expect, it } from 'vitest';
import { databaseConnection, sessionDatabaseUrl } from './connection';

it('pins the database CA and keeps non-TLS URL options when configuring pg', () => {
  const dsn = 'postgresql://user@db.example.com/app?application_name=amate';
  expect(databaseConnection(dsn, '')).toEqual({ connectionString: dsn });
  expect(databaseConnection(dsn + '&sslmode=verify-full', 'test CA')).toEqual({
    connectionString: dsn, ssl: { ca: 'test CA', rejectUnauthorized: true },
  });
  expect(() => databaseConnection(dsn + '&sslmode=no-verify', 'test CA')).toThrow('DATABASE_SSL_CA');
});

it.each([
  'postgresql://postgres@db.example.supabase.co:5432/postgres',
  'postgresql://amate_app.example@aws-0-region.pooler.supabase.com:5432/postgres',
  'postgresql://amate_app@127.0.0.1:55322/postgres',
])('accepts a persistent PostgreSQL session at %s', url => {
  expect(sessionDatabaseUrl(url)).toBe(url);
});

it.each([
  'postgresql://postgres@db.example.supabase.co:6543/postgres',
  'postgresql://amate_app.example@aws-0-region.pooler.supabase.com:6543/postgres',
  'postgresql://user@endpoint-pooler.example.org/db',
  'postgresql://user@db.example.org/db?pgbouncer=true',
])('rejects transaction pooling for advisory locks at %s', url => {
  expect(() => sessionDatabaseUrl(url)).toThrow('session pooler');
});
