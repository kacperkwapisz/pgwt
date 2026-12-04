#!/bin/sh
# Prints a version's section of CHANGELOG.md, which the release workflow publishes as the GitHub release notes:
#   tools/release-notes.sh 0.1.0
# Fails when the section is missing or still says "unreleased", so a release can't go out without its notes and date.
set -eu

version="${1:?usage: tools/release-notes.sh VERSION}"
changelog="$(dirname "$0")/../CHANGELOG.md"
heading="$(grep -F "## [$version] - " "$changelog" || true)"

if [ -z "$heading" ]; then
  echo "CHANGELOG.md has no section for $version; add one before tagging v$version" >&2
  exit 1
fi

case "$heading" in
  *unreleased*)
    echo "CHANGELOG.md still says $version is unreleased; replace it with today's date before tagging v$version" >&2
    exit 1
    ;;
esac

awk -v heading="$heading" '
  $0 == heading { found = 1; next }
  found && (/^## \[/ || /^\[[^]]+\]: /) { exit }
  found { print }
' "$changelog" | sed -e '/./,$!d'
