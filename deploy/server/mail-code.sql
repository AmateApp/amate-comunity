-- Only an operator with access to the server terminal can issue a setup code.
-- Generating another code invalidates the previous one without changing mail.
WITH issued AS MATERIALIZED (SELECT gen_random_uuid()::text AS code),
saved AS (
  INSERT INTO server_mail (id, setup_hash, expires_at)
  SELECT 1, encode(sha256(convert_to(code, 'UTF8')), 'hex'), now() + interval '10 minutes' FROM issued
  ON CONFLICT (id) DO UPDATE SET setup_hash = excluded.setup_hash, expires_at = excluded.expires_at
  RETURNING id
)
SELECT code FROM issued, saved;
