# Changelog

pgwt's notable changes, newest first, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format. Versions
follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The release workflow publishes each version's
section as its GitHub release notes.

## [0.2.0] - unreleased

### Changed

- **`settings` in `pgwt.toml` is an allow-list.** It takes settings that tune a local server (memory, connections,
  timeouts, time zone, logging, the planner, WAL sizes, `pg_stat_statements` and `auto_explain`) and refuses, by name,
  anything that runs a command, opens a listener, loads another library or names a file (`listen_addresses`,
  `*_command`, `ssl*`, `archive*`, `restore*`, `*_preload_libraries`, `dynamic_library_path`, `log_directory`, …), so a
  repository's config can't make your Postgres run its commands. A config that set one of them now fails with
  `config_invalid`.
- **Servers always listen on 127.0.0.1 only.** The address goes on the server's command line, so neither a config
  file nor `ALTER SYSTEM` can widen it.
- **A cached Postgres build is checked again before every start**, against pinned hashes of every unpacked file,
  instead of trusting the `.pgwt-sha256` note written at download. The first start in a data folder reads every file
  (0.3–0.5 s for the macOS build); later starts compare inodes, sizes and change times (about 10 ms). A changed build
  is refused with `checksum_mismatch`.
- **Every server has its own random password** instead of the shared `postgres`/`postgres` default, stored in the
  instance folder (`password`, mode 0600) and handed out by `pgwt url`, `env` and `exec`. Other programs on the
  machine can reach 127.0.0.1, so a shared default let any of them into every server. A server from 0.1.0 gets its
  own on its next start; its URL changes once. `password` in `pgwt.toml` no longer defaults to `postgres` and sets a
  fixed one only when given. `template.json` no longer records a password.
- **Settings a client changes don't outlive a restart.** Every start pins the listen address, port, socket folder,
  `unix_socket_permissions=0700`, `archive_mode=off`, pgwt's `pg_hba.conf` and, on Postgres 17 and later,
  `allow_alter_system=off` on the server's command line, writes `pg_hba.conf` again and empties
  `postgresql.auto.conf` (and says what it held). Before, a client's `ALTER SYSTEM` could move the port, open the
  unix socket to everyone with trust login, or turn on WAL archiving, and it stayed after `pgwt down` and `up`.
- **The unix socket moved to its own folder**, `<instance>/socket`, which is 0700, as is the socket.
- **`PGWT_PG_BIN` needs `PGWT_PG_BIN_UNCHECKED=1`**, since pgwt can't check those binaries, and logs that they're
  unchecked on every use. `pgwt doctor` reports them as a warning.
- The `initdb` that new servers clone moved from the cache to the data folder, so the cache holds only checked
  binaries and may be read-only. The first `up` after upgrading runs `initdb` once more; the old copies in
  `~/.cache/pgwt/base` can be deleted.
- Unquoted dotted settings in `pgwt.toml` (`auto_explain.log_min_duration = "1s"`, which TOML reads as a table) are
  read as the dotted name and checked against the allow-list, instead of failing with "Invalid input".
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

[0.2.0]: https://github.com/kacperkwapisz/pgwt/releases/tag/v0.2.0
[0.1.0]: https://github.com/kacperkwapisz/pgwt/releases/tag/v0.1.0
