# Security policy

## Reporting a vulnerability

Report it privately through GitHub: on the repository's
[Security tab](https://github.com/kacperkwapisz/pgwt/security), choose **Report a vulnerability**
([direct link](https://github.com/kacperkwapisz/pgwt/security/advisories/new)). Only the maintainer sees the report.
Please don't open a public issue, pull request or discussion for it.

Include what you found, how to reproduce it, and the output of `pgwt --version` and `pgwt doctor --json`. Once a fix
is released, the advisory is published with credit to you, unless you'd rather not be named.

## Supported versions

Fixes go into the latest release only. pgwt is before 1.0, so upgrade to the newest version to get them.

| Version | Supported |
|---|---|
| Latest 0.x release | Yes |
| Older releases | No |

## Scope

In scope:

- `install.sh`: downloading the release binary and checking it against the release's `SHA256SUMS`, and where it
  installs it.
- Postgres downloads: the SHA-256 pins in `src/binaries.ts`, the check against Maven Central's published checksum for
  unpinned versions, and unpacking the archive (`src/zip.ts`, `tar`).
- The release binaries and `SHA256SUMS` that `.github/workflows/release.yml` builds and publishes.
- Anything else where pgwt itself lets another local user or process read or change your data, or run code as you
  (the data and cache folders, locks, the unix socket, `PGWT_PG_BIN`).

Out of scope, because pgwt is built for disposable development databases and says so in the README:

- `fsync=off`, and what a client that logged in can do: its role is a superuser, as in the official Docker image.
  A way to log in to another user's server, or to keep a setting pgwt pins (README › Security), is in scope.
- Vulnerabilities in Postgres itself. Report those to the
  [PostgreSQL security team](https://www.postgresql.org/support/security/); pgwt picks up fixed builds by pinning
  newer versions.
- Running pgwt in production.
