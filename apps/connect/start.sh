#!/bin/sh
set -eu
unset LAN_IP
if [ "${PROVIDER:-}" = lan ] && [ -z "${ORIGIN:-}" ]; then
  ORIGIN=$(sh apps/connect/lan-ips.sh)
  if [ "$(printf '%s\n' "$ORIGIN" | grep -c '^https://')" != 1 ]; then
    echo "Run make lan-ips, then try again with ORIGIN=https://PRIVATE_IP." >&2
    exit 1
  fi
  export ORIGIN
fi
# Use the same Node as Server. Only two non-secret values enter the validator.
CONNECT_HOST=$(docker run --rm --network none -e PROVIDER -e ORIGIN \
  -v "$PWD/apps/connect/config.mjs:/config.mjs:ro" node:24-bookworm-slim node /config.mjs)
export CONNECT_HOST
export CONNECT_NODE="${CONNECT_HOST%%.*}"
export CONNECT_UID="$(id -u)" CONNECT_GID="$(id -g)"
case "$PROVIDER" in
  cloudflare) file=.local/cloudflare.token ;;
  tailscale) file=.local/tailscale.key ;;
  proxy) file= ;;
  lan) file=; export LAN_IP="$CONNECT_HOST" ;;
esac
if [ -n "$file" ] && { [ ! -f "$file" ] || [ ! -s "$file" ]; }; then
  echo "Save the credential in $file with permissions 600. See apps/connect/README.md." >&2
  exit 1
fi
engine=$(sed -n 's/^AMATE_DATABASE=//p' "$SERVER_ENV")
remote() { docker compose --profile "${engine:-postgres}" --env-file "$SERVER_ENV" -f compose.yaml -f apps/connect/compose.yaml "$@"; }
remote --profile "$PROVIDER" config --quiet
remote --profile development stop mail
remote --profile '*' rm -s -f lan tailscale cloudflare
if ! remote --profile "$PROVIDER" up -d --build --wait --wait-timeout 240; then
  remote --profile '*' stop lan tailscale cloudflare
  echo 'Connect failed to start. Run make disconnect to return to localhost.' >&2
  exit 1
fi
if [ "$PROVIDER" = lan ]; then
  umask 077
  check_lan() {
    mkdir -p .local || return 1
    network=$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}' "$(remote --profile lan ps -q lan)") || return 1
    remote --profile lan exec -T lan cat /data/caddy/pki/authorities/local/root.crt > .local/amate-lan.crt || return 1
    docker run --rm --network "$network" -e ORIGIN -v "$PWD/.local/amate-lan.crt:/ca.crt:ro" \
      -v "$PWD/apps/connect:/connect:ro" node:24-bookworm-slim node /connect/lan-check.mjs
  }
  if ! check_lan; then
    remote --profile lan stop lan
    echo 'HTTPS verification failed. LAN access stopped. Run make disconnect to return to localhost.' >&2
    exit 1
  fi
  echo "Install only the public certificate .local/amate-lan.crt on authorized devices. Verify the fingerprint over a trusted channel."
  echo "Do not forward port 443 from the Internet. Restrict the firewall to your home network."
fi
if [ "$PROVIDER" = tailscale ]; then
  if ! remote --profile tailscale exec -T tailscale tailscale status --json | docker run -i --rm --network none -e CONNECT_HOST node:24-bookworm-slim node -e '
    const { Self } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (Self.DNSName.replace(/\.$/, "") !== process.env.CONNECT_HOST) {
      console.error("Tailscale assigned the name", Self.DNSName);
      process.exit(1);
    }
  '; then
    remote --profile tailscale stop tailscale
    echo 'Check the node name and run make connect or make disconnect again.' >&2
    exit 1
  fi
fi
printf 'Amate Connect · %s\n%s/mcp\n' "$PROVIDER" "$ORIGIN"
