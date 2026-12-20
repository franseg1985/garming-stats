#!/bin/sh
# Fix ownership of mounted data (bind mounts, `docker compose cp`, rsync...)
# and drop root privileges before starting the server.
set -e

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/public/data /app/home
  chown -R "$PUID:$PGID" /app/public/data /app/home
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups "$@"
fi

exec "$@"
