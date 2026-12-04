#!/usr/bin/env bash
# Runs a command and fails it when it took longer than its budget, so CI stays fast:
#   tools/budget.sh <seconds> <command> [args…]
# The command's own failure wins; a command that passed but took too long exits 1 with the time it took.
set -uo pipefail
budget=$1
shift
start=$SECONDS
"$@"
status=$?
took=$((SECONDS - start))
if [ "$status" -ne 0 ]; then
  exit "$status"
fi
if [ "$took" -gt "$budget" ]; then
  echo "::error::$1 took ${took} s, over its ${budget} s budget" >&2
  exit 1
fi
echo "$1 took ${took} s of its ${budget} s budget"
