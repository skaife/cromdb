#!/bin/sh
# Writes config.json beside the app, naming the server this copy talks to:
# CROMDB_SERVER, set in compose.yaml.
set -eu
case "${CROMDB_SERVER:-}" in
  http://* | https://*) ;;
  *) echo "CROMDB_SERVER must be the server's address, starting http:// or https://" >&2; exit 1 ;;
esac
case "$CROMDB_SERVER" in
  *[!A-Za-z0-9.:/_-]*) echo "CROMDB_SERVER has a character it can't have: $CROMDB_SERVER" >&2; exit 1 ;;
esac
printf '{ "server": "%s" }\n' "$CROMDB_SERVER" > /usr/share/nginx/html/config.json
echo "config.json: the app talks to $CROMDB_SERVER"
