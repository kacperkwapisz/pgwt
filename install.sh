#!/bin/sh
# Installs pgwt from its GitHub release, checking the binary against the release's SHA256SUMS:
#   curl -fsSL https://raw.githubusercontent.com/kacperkwapisz/pgwt/main/install.sh | sh
# PGWT_VERSION=v0.1.0 picks a release (default: the latest); PGWT_INSTALL_DIR picks the folder (default: ~/.local/bin).
set -eu

repo="kacperkwapisz/pgwt"
version="${PGWT_VERSION:-latest}"
install_dir="${PGWT_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "pgwt install: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "pgwt has builds for macOS and Linux, not $(uname -s)" ;;
esac

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "pgwt has builds for arm64 and x64, not $(uname -m)" ;;
esac

# A shell running under Rosetta reports x86_64 on an Apple Silicon Mac; the native build is the one to use.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi

platform="$os-$arch"

if [ -n "${PGWT_DOWNLOAD_URL:-}" ]; then
  base="$PGWT_DOWNLOAD_URL"
elif [ "$version" = latest ]; then
  base="https://github.com/$repo/releases/latest/download"
else
  base="https://github.com/$repo/releases/download/$version"
fi

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q "$1" -O "$2"
  else
    fail "needs curl or wget"
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail "needs sha256sum or shasum to check the download"
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Downloading pgwt ($version) for $platform"
download "$base/pgwt-$platform" "$tmp/pgwt" || fail "couldn't download $base/pgwt-$platform"
download "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "couldn't download $base/SHA256SUMS"

expected="$(awk -v name="pgwt-$platform" '$2 == name { print $1 }' "$tmp/SHA256SUMS")"
actual="$(sha256 "$tmp/pgwt")"

[ -n "$expected" ] || fail "SHA256SUMS has no line for pgwt-$platform"
[ "$expected" = "$actual" ] || fail "the download doesn't match SHA256SUMS (expected $expected, got $actual); nothing was installed"

mkdir -p "$install_dir"
chmod +x "$tmp/pgwt"
mv "$tmp/pgwt" "$install_dir/pgwt"
echo "Installed $("$install_dir/pgwt" --version | head -n 1) to $install_dir/pgwt (checksum verified)"

case ":$PATH:" in
  *":$install_dir:"*) ;;
  *) echo "Add $install_dir to your PATH, e.g. in ~/.zshrc or ~/.bashrc: export PATH=\"$install_dir:\$PATH\"" ;;
esac

if [ "$os" = linux ] && ! command -v xz >/dev/null 2>&1; then
  echo "pgwt unpacks Postgres with tar and xz, and xz isn't installed: apt install xz-utils (or dnf install xz)"
fi
