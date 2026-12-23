#!/bin/sh
set -eu
env_file=${1:?path to saved environment}
backup=${2:?backup directory}
project=${3:?new project name}
case "$project" in amate-restore-[a-z0-9]*) ;; *) echo 'Choose a new amate-restore- project name' >&2; exit 2;; esac
(cd "$backup" && (shasum -a 256 -c SHA256SUMS 2>/dev/null || sha256sum -c SHA256SUMS))
for vol in database lite ipc objects; do
  if docker volume inspect "${project}_${vol}" >/dev/null 2>&1; then echo 'Destination already exists' >&2; exit 1; fi
done
provider=postgres
db=db
if test -f "$backup/lite.tar.gz"; then provider=pglite; db=pglite; fi
umask 077
dest=".local/$project.env"
test ! -e "$dest"
sed -e "s/^AMATE_DATABASE=.*/AMATE_DATABASE=$provider/" -e "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=$provider/" -e '/^PGLITE_GENERATION=/d' -e '/^PG_GENERATION=/d' "$env_file" > "$dest"
compose() { docker compose -p "$project" --env-file "$dest" -f compose.yaml --profile "$provider" "$@"; }
compose build collab
if [ "$db" = pglite ]; then compose build pglite; fi
compose create "$db" storage
docker run --rm -i -v "${project}_objects:/restore" alpine:3.23 tar xzf - -C /restore < "$backup/objects.tar.gz"
if [ "$db" = pglite ]; then
  docker run --rm -i -v "${project}_lite:/restore" alpine:3.23 sh -ec 'mkdir /restore/db; tar xzf - -C /restore/db; chown -R 1000:1000 /restore' < "$backup/lite.tar.gz"
fi
compose up -d --wait "$db" storage
if [ "$db" = db ]; then
  sh infra/selfhost/restore-db.sh "$backup/db.dump" docker compose -p "$project" --env-file "$dest" -f compose.yaml --profile postgres
fi
compose run --rm --no-deps migrate
compose run --rm --no-deps storage-init
compose exec -T storage /garage bucket info amate >/dev/null
echo "Restored into $project. Set unused ports in $dest then run COMPOSE_PROJECT_NAME=$project make server SERVER_ENV=$dest"
