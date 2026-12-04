# Changelog

pgwt's notable changes, newest first, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. Versions
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The release workflow publishes each version's
section as its GitHub release notes.

## [Unreleased]

### Changed

- The agent skill moved to `skills/pgwt/SKILL.md`, so `npx skills add kacperkwapisz/pgwt` installs only the skill (8 KB) instead of copying the whole repository.

## [0.1.0] - 2026-12-04

The first release.

### Added

- `pgwt up`, `url`, `env`, `exec` and `psql`: one native Postgres 17 or 18 server per git worktree on 127.0.0.1, with
  a port that stays the same for that worktree. A new server is a clone of one `initdb` (about 0.2 s).
- `pgwt down`, `reset`, `status` and `logs`, and `pgwt rm --yes`, which stops this worktree's server and deletes its
  data.
- Templates: `pgwt template build NAME -- <command>` keeps a migrated and seeded data folder, and new worktrees and
  `pgwt reset` start from a clone of it (`clonefile(2)` on macOS, reflinks on btrfs and XFS). pgwt warns when the
  files a template lists change.
- An idle watcher that stops a server after 15 minutes without clients and exits when no server runs. It's off in CI.
- `pgwt gc` lists or deletes the data of deleted worktrees and superseded templates.
- `pgwt doctor` checks the platform, binaries, tools, disk, this worktree's server, the watcher and templates, and
  says how to fix each problem.
- `pgwt install` downloads zonky's Postgres builds from Maven Central once per version. pgwt pins their SHA-256 and
  refuses a download that doesn't match. `PGWT_PG_BIN` uses your own binaries instead.
- `pgwt.toml` config: version, database, user, password, port, locale, idle timeout, variable names, template and
  Postgres settings.
- `--json` on every command. Errors carry a stable `code` and map to exit codes 1 to 7 (listed in the README).
- Binaries for macOS and Linux on arm64 and x64, an `install.sh` that checks them against the release's `SHA256SUMS`,
  and `SKILL.md`, which teaches coding agents to use pgwt.

[0.1.0]: https://github.com/kacperkwapisz/pgwt/releases/tag/v0.1.0
