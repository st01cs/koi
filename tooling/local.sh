#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export PATH="$PWD/.local/tools/node_modules/.bin:$PWD/.local/tools/node_modules/@embedded-postgres/darwin-arm64/native/bin:$PATH"
if [ -d .local/pgdata ] && ! pg_ctl -D "$PWD/.local/pgdata" status >/dev/null 2>&1; then
  pg_ctl -D "$PWD/.local/pgdata" -l "$PWD/.local/pg.log" -o '-p 55432 -h 127.0.0.1' start
fi
pnpm db:migrate
exec pnpm dev
