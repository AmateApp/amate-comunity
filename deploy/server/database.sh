#!/bin/sh
# Never source user files or send credentials as CLI parameters.
set -eu
umask 077
env=${SERVER_ENV:-.local/server.env}
source=$(sed -n 's/^AMATE_DATABASE=//p' "$env")
target=${TARGET:-}
case "$target" in postgres|pglite|supabase|external) ;; *) echo 'Use TARGET=pglite, postgres, supabase or external.' >&2; exit 2;; esac
test "$target" != "$source" || { echo 'Already using this provider.'; exit 2; }
case "$source:$target" in
  external:supabase|supabase:external) echo 'Move to local PostgreSQL first to isolate the two sets of credentials.'; exit 2;;
esac
case "$source:$target" in
  *external*|*supabase*) test -s .local/database-owner.env || { echo 'Configure the dedicated database in .local/database-owner.env first.'; exit 1; };;
esac
mkdir .local/database.lock || { echo 'A database migration is in progress.'; exit 1; }
tmp=$(mktemp "$env.XXXXXX")
trap 'rm -f "$tmp"; rmdir .local/database.lock' EXIT
gen=data_$(openssl rand -hex 8)
sed -e "s/^AMATE_DATABASE=.*/AMATE_DATABASE=$target/" -e "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=$target/" "$env" > "$tmp"
case "$target" in
  postgres) sed -i.bak '/^PG_GENERATION=/d' "$tmp"; echo "PG_GENERATION=$gen" >> "$tmp";;
  pglite) sed -i.bak '/^PGLITE_GENERATION=/d' "$tmp"; echo "PGLITE_GENERATION=$gen" >> "$tmp";;
esac
rm -f "$tmp.bak"
current() { docker compose --env-file "$env" -f compose.yaml --profile "$source" "$@"; }
next() { docker compose --env-file "$tmp" -f compose.yaml --profile "$target" "$@"; }
job() { current run -T --no-deps --rm -e TARGET migrate node /app/packages/db/transfer.mjs "$@"; }
# Build the operator tools even if this installation uses development images.
current build collab
case "$target" in
  postgres) next up -d --wait db;;
  pglite) next up -d --build --wait pglite;;
esac
job --preflight
next run --rm --no-deps -T migrate
case "$target" in
  external|supabase)
    next run --rm --no-deps -T migrate node /app/packages/db/remote-app.mjs > "$tmp.runtime"
    grep -q "^AMATE_REMOTE_URL=" "$tmp.runtime" || exit 1
    mv "$tmp.runtime" .local/database-app.env;;
esac
echo "Closing writers. If verification fails the original database remains selected."
current stop -t 90 proxy maintenance web collab
job
cp "$env" "$env.before-$gen"
mv "$tmp" "$env"
case "$source" in
  postgres) current stop db;;
  pglite) current stop pglite;;
esac
echo "Database switched to $target. Restart with the same make server, make dev or make connect command."
