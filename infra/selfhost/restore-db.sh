#!/bin/sh
# Restore only Amate's objects into a freshly initialized PostgreSQL database.
set -eu
db=db
owner=amate_owner
database=amate
dump=$1
shift
occupied=$("$@" exec -T "$db" psql -XAt -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$owner" -d "$database" \
  -c "SELECT to_regnamespace('drizzle') IS NOT NULL OR EXISTS (SELECT FROM pg_tables WHERE schemaname='public')")
if [ "$occupied" != f ]; then
  echo 'La restauración requiere una base vacía para los datos de Amate.' >&2
  exit 1
fi
"$@" exec -T "$db" psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$owner" -d "$database" < packages/db/access.sql
"$@" exec -T "$db" sh -eu -c '
  tmp=$(mktemp -d)
  trap '\''rm -rf "$tmp"'\'' EXIT
  cat > "$tmp/db.dump"
  pg_restore --list "$tmp/db.dump" > "$tmp/toc"
  # A schema-filtered pg_dump includes CREATE SCHEMA public. The database already owns it.
  sed "/ SCHEMA - public /d; / COMMENT - SCHEMA public /d" "$tmp/toc" > "$tmp/amate.toc"
  pg_restore --single-transaction --no-owner --no-acl -L "$tmp/amate.toc" \
    -h 127.0.0.1 -U "$1" -d "$2" "$tmp/db.dump"
' sh "$owner" "$database" < "$dump"
