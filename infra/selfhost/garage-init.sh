#!/bin/sh
set -eu
node=$(/garage node id 2>/dev/null | cut -d@ -f1)
if /garage layout show | grep -Eq 'Current cluster layout version: 0$'; then
  /garage layout assign -z local -c 10G "$node"
  /garage layout apply --version 1
fi
/garage bucket info amate >/dev/null 2>&1 || /garage bucket create amate
/garage key info "$AWS_ACCESS_KEY_ID" >/dev/null 2>&1 || /garage key import --yes -n amate "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" >/dev/null
/garage bucket allow --read --write amate --key "$AWS_ACCESS_KEY_ID"
