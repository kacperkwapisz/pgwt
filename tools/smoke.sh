#!/usr/bin/env bash
# Smoke test for a built pgwt binary, run by the release workflow on each platform before anything is published:
#   tools/smoke.sh dist/pgwt-linux-x64
# It works in a throwaway HOME and folder, and stops every server it started.
set -euo pipefail

pgwt=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
work=$(mktemp -d)
export HOME="$work/home" PGWT_NO_WATCH=1
mkdir -p "$HOME" "$work/app"
cd "$work/app"
trap '"$pgwt" down --all >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

"$pgwt" --version
"$pgwt" up
# shellcheck disable=SC2016 # the template command expands DATABASE_URL itself
"$pgwt" template build seeded -- sh -c 'test -n "$DATABASE_URL" && echo "seeding $DATABASE_URL"'
"$pgwt" reset --from seeded
"$pgwt" status
if command -v psql >/dev/null; then
  "$pgwt" psql -v ON_ERROR_STOP=1 -c 'create extension pg_trgm' -c 'create extension btree_gin' -c 'select version()'
fi
"$pgwt" down
echo "smoke test passed"
