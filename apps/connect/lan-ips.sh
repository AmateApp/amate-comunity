#!/bin/sh
# Run on the host, never inside the web container. Exclude loopback and bridges.
set -eu
if command -v ip >/dev/null; then
  ip -o -4 addr show up | awk '$2 !~ /^(docker|br-|veth|tun|utun|tailscale)/ {split($4, a, "/"); print a[1]}'
elif command -v ifconfig >/dev/null; then
  ifconfig | awk '/^[^ \t]/ {skip=$1 ~ /^(bridge|veth|tun|utun|tailscale)/} !skip && $1=="inet" {print $2}'
else
  echo "Set ORIGIN=https://PRIVATE_IP using the private IP address of the server." >&2
  exit 1
fi | awk '/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/{print "https://" $1}' | sort -u
