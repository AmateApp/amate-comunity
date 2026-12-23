#!/bin/sh
# Back up the database and local objects at the same write boundary.
set -eu
umask 077
env_file=$1
provider=$(sed -n 's/^AMATE_DATABASE=//p' "$env_file")
compose() { docker compose --env-file "$env_file" -f compose.yaml --profile "$provider" "$@"; }
mkdir -p .local/backups
dest=$(mktemp -d "$(pwd)/.local/backups/amate-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX")
store=$(compose ps -q storage)
[ -n "$store" ] && [ -n "$(compose ps -q web)" ] || { echo 'Start the installation first' >&2; exit 1; }
restore_services() {
  if [ "$provider" = pglite ]; then compose start pglite; fi
  compose start storage collab web proxy maintenance
}
trap restore_services EXIT
compose stop -t 90 proxy maintenance web collab storage
database=db.dump
case "$provider" in
  postgres)
    compose exec -T db pg_dump -h 127.0.0.1 -U amate_owner -d amate --schema=public --schema=drizzle --no-owner --no-acl -Fc > "$dest/$database";;
  pglite)
    lite=$(compose ps -q pglite)
    gen=$(sed -n 's/^PGLITE_GENERATION=//p' "$env_file")
    compose stop -t 90 pglite
    database=lite.tar.gz
    docker run --rm --volumes-from "$lite:ro" alpine:3.23 tar czf - -C "/data/${gen:-db}" . > "$dest/$database";;
  supabase|external)
    # Hosted databases are dedicated to Amate. Only back up Amate's schemas.
    docker run --rm -i postgres:18-alpine sh -ec '
      read -r PGDATABASE
      export PGDATABASE PGSSLMODE=verify-full PGSSLROOTCERT=system
      exec pg_dump --schema=public --schema=drizzle --no-owner --no-acl -Fc
    ' > "$dest/$database" <<URL
$(sed -n "s/^AMATE_REMOTE_URL='\(.*\)'$/\1/p" .local/database-owner.env)
URL
    ;;
  *) exit 1;;
esac
docker run --rm --volumes-from "$store:ro" alpine:3.23 tar czf - -C /var/lib/garage . > "$dest/objects.tar.gz"
(cd "$dest" && (shasum -a 256 "$database" objects.tar.gz 2>/dev/null || sha256sum "$database" objects.tar.gz) > SHA256SUMS)
echo "Backup completed in $dest"
