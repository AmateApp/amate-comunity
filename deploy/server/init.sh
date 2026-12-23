#!/bin/sh
set -eu
umask 077
file=${1:-.local/server.env}
mkdir -p "$(dirname "$file")"
if [ -f "$file" ]; then exit 0; fi
tmp=$(mktemp "${file}.XXXXXX")
trap 'rm -f "$tmp"' EXIT
{
  echo 'AMATE_DATABASE=postgres'
  echo 'COMPOSE_PROFILES=postgres'
  echo 'AMATE_MODE=production'
  echo 'APP_PORT=3180'
  echo 'AMATE_APP_PORT=3181'
  echo 'MAIL_PORT=9125'
  echo 'MONITOR_PORT=9198'
  echo 'OLLAMA_MODEL=qwen3:1.7b'
  for key in DB_OWNER_PASSWORD APP_DB_PASSWORD REDIS_PASSWORD BETTER_AUTH_SECRET COLLABORATION_SECRET CRON_SECRET GARAGE_RPC_SECRET GARAGE_SECRET_ACCESS_KEY; do
    value=$(openssl rand -hex 32)
    printf '%s=%s\n' "$key" "$value"
  done
  id=$(openssl rand -hex 12)
  printf 'GARAGE_ACCESS_KEY_ID=GK%s\n' "$id"
} > "$tmp"
ln "$tmp" "$file" || test -f "$file"
