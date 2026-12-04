# pgwt

[![Check](https://github.com/kacperkwapisz/pgwt/actions/workflows/check.yml/badge.svg?branch=main)](https://github.com/kacperkwapisz/pgwt/actions/workflows/check.yml)
[![Latest release](https://img.shields.io/github/v/release/kacperkwapisz/pgwt?sort=semver)](https://github.com/kacperkwapisz/pgwt/releases/latest)
[![License: MIT](https://img.shields.io/github/license/kacperkwapisz/pgwt)](LICENSE.md)

A Postgres server for every git worktree, running natively on your machine, without Docker.

Each worktree you or a coding agent opens needs its own database, or two branches end up migrating the same schema.
With Docker that means a container per worktree inside a VM that holds 0.4–2 GB of RAM even while idle. pgwt runs
Postgres as plain processes instead: about 18 MB per idle server, and no VM.

`pgwt up` in a worktree starts that worktree's own Postgres 17 or 18 on 127.0.0.1 and prints its URL. The data
lives in `~/.local/share/pgwt`, outside the repo. A new worktree gets a fresh server in about 0.2 s, or a copy of a
migrated and seeded template in about the same time, and a server nobody has connected to for 15 minutes stops on
its own.

```console
$ pgwt up
pgwt: created app-3f1c09aa from a fresh initdb (clonefile) and started it in 0.18 s
postgresql://postgres:Xq3ZpT8wLm2NvB7cRk4YdF9sHj6GaE1u@127.0.0.1:56837/postgres

$ pgwt exec -- bun run test        # DATABASE_URL is set for the command
```

It's meant for development and tests, where the data is disposable. Don't run production on it.

## Compared with Docker

pgwt started on a Mac where five projects each ran a Postgres container in Docker. A
[benchmark on that Mac](docs/benchmark-2026-12-04.md) compared the official `postgres:17-alpine` image with the same
Postgres run natively from portable builds:

| | Docker (OrbStack) | pgwt |
|---|---:|---:|
| New server with empty data | 8.2 s (4.5 s with `initdb --no-sync`) | 0.18–0.24 s |
| Start a stopped server | 1.9 s | 0.12–0.20 s |
| Stop | 1.4–1.7 s | 0.06–0.08 s |
| New server from a 435 MB seeded template | (no equivalent) | 0.16–0.34 s |
| Idle RAM, one server | 18 MiB, plus the VM | 17.6–17.8 MB |
| Idle RAM, five servers | 95 MiB, plus the VM | 88–98 MB |
| VM | 0.4–2.0 GB (OrbStack Helper RSS) | none |

Docker numbers are medians from the benchmark; pgwt's are the medians of two runs of `tools/bench.ts` at different
machine loads ([raw output](docs/measurements-2026-12-04.md)). The same benchmark ran a 3,208-test suite against both
setups: all tests passed on both once the native server used `max_connections=100` and `timezone=UTC`, which are pgwt's
defaults.

Per server, the RAM is the same; the saving is the VM, and you get it once no project on the machine needs Docker.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/kacperkwapisz/pgwt/main/install.sh | sh
```

The script downloads the binary for your platform (macOS or Linux, arm64 or x64) from the latest
[release](https://github.com/kacperkwapisz/pgwt/releases), checks it against the release's `SHA256SUMS`, and puts it
in `~/.local/bin`. `PGWT_VERSION=v0.1.0` picks a release and `PGWT_INSTALL_DIR` another folder. You can also download
`pgwt-<os>-<arch>` from a release yourself; it's a single file with no dependencies.

The first `pgwt up` downloads Postgres once per version (a 14–71 MB download, see [How it works](#how-it-works)). On Linux, `tar`
needs `xz` to unpack it (`apt install xz-utils`). `pgwt psql` needs a `psql` client on your PATH
(`brew install libpq`, `apt install postgresql-client`), because the Postgres builds pgwt uses contain only the server.

## Use it

```sh
pgwt up                       # start this worktree's server, print its URL
eval "$(pgwt env)"            # export DATABASE_URL and PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE
pgwt exec -- bun run dev      # run one command with those set; the server keeps running afterwards
TEST_DATABASE_URL=$(pgwt url) bun run test
pgwt psql                     # psql against this worktree's server
pgwt down                     # stop it (it stops by itself after 15 idle minutes)
pgwt rm --yes                 # stop it and delete its data
pgwt status                   # every pgwt server on this machine
pgwt doctor                   # what's wrong, and how to fix it
```

Each worktree keeps its port across restarts, so the URL stays the same and can go in an untracked `.env.local`
(`pgwt env --dotenv >> .env.local`). Two worktrees never share a port or data. Every command takes `--json`.

| Command | What it does |
|---|---|
| `up` | Start this worktree's server, creating its data on first use; prints the URL |
| `url [--db NAME]` | Print the URL (starting the server if needed); `--db` swaps the database name |
| `env [--dotenv] [--name VAR]` | Print the variables as `export` lines for `eval`, or as `KEY=value` lines |
| `exec -- <command>` | Start the server, run the command with the variables set, return its exit code |
| `psql [args]` | Run `psql` from your PATH against this worktree's server |
| `down [--all]` | Stop this worktree's server, or every server |
| `rm [--yes]` | Stop this worktree's server and delete its data; asks first, and without a terminal refuses unless `--yes` |
| `reset [--from NAME]` | Throw this worktree's data away and start again from a template, or from empty |
| `status` | Every instance on the machine: worktree, port, running or not, RAM, disk, version |
| `logs [--lines N]` | The end of this worktree's Postgres log |
| `doctor` | Check the platform, binaries, tools, disk and this worktree's server, with a fix for each problem |
| `gc [--yes]` | List (or with `--yes`, delete) data of deleted worktrees and superseded templates |
| `template build NAME [--files GLOB] [--force] [-- <command>]` | Build a template (below) |
| `template list [--all]`, `template rm NAME [--key KEY]` | List or remove templates |
| `install [VERSION]` | Download a Postgres version ahead of time (useful in CI) |

`pgwt rm --json` prints `{"id": "…", "removed": true}`, and `"removed": false` when the worktree had no data, so
running it twice is safe. `pgwt gc` cleans up after worktrees you already deleted.

## When something fails

`pgwt doctor` checks what pgwt needs and prints one line per check, marked `ok`, `warn` or `fail`, with the fix
under each problem: that the platform has builds, that the configured Postgres is downloaded and its SHA-256 matches
the pinned one, `tar` and `xz` on Linux, `psql` on your PATH, that the data folder is writable, free disk space, this
worktree's server (running, a stale `postmaster.pid`, its port taken by another program, data from another Postgres
major), whether the idle watcher runs while servers do, and templates whose files changed since the build. It exits 1
when a check fails and 0 otherwise; `--json` prints `{"ok": …, "checks": [{"name", "status", "message", "fix",
"code"}]}`.

Every error has a code, and with `--json` it's printed on stdout as `{"error": "…", "code": "download_failed"}`.
Without `--json` the message goes to stderr. The exit code tells the kind of error:

| Exit | Codes | Meaning |
|---:|---|---|
| 1 | `internal`, `lock_timeout`, `copy_failed` | Anything else; `lock_timeout` means another pgwt held a lock pgwt needed and didn't let go |
| 2 | `unknown_command`, `usage`, `config_invalid`, `confirmation_required` | Wrong command, option or `pgwt.toml`; `confirmation_required` is `rm` without `--yes` and no terminal to ask in |
| 3 | `platform_unsupported`, `version_unsupported`, `binaries_invalid`, `psql_missing` | No Postgres build or version for this machine, a broken `PGWT_PG_BIN`, or no `psql` for `pgwt psql` |
| 4 | `port_taken`, `ports_exhausted`, `initdb_failed`, `start_failed`, `stop_failed` | The server couldn't get a port, start or stop; a failed start quotes the end of the Postgres log |
| 5 | `download_failed`, `checksum_mismatch`, `unpack_failed` | Downloading Postgres failed, it didn't match its pinned SHA-256, or `tar` couldn't unpack it |
| 6 | `template_missing`, `template_version_mismatch`, `template_command_failed` | The template isn't built, was built for another Postgres major, or its command failed |
| 7 | `major_version_mismatch` | This worktree's data is from another Postgres major than the config asks for; `pgwt reset` starts over |

`pgwt exec` exits with its command's code. Codes stay stable between releases; new ones may be added.

## Templates

Running migrations and seeds for every new worktree is slow. A template runs them once and keeps the result:

```sh
pgwt template build seeded -- bun run db:migrate
```

pgwt starts a fresh server, runs the command with `DATABASE_URL` set, stops the server and keeps its data folder.
`pgwt reset --from seeded` then replaces this worktree's data with a copy. On macOS the copy is a single
`clonefile(2)` call: a 435 MB template cloned in 9 ms, against 363 ms for `cp -c -R` and 1.3 s for `cp -R`, and the
clone takes no extra disk space until a block changes. On Linux, btrfs and XFS share blocks with reflinks; other file
systems get a plain copy.

Name the template in `pgwt.toml` and every new worktree starts from it, and pgwt tells you when the files it was built
from have changed:

```toml
template = "seeded"

[templates.seeded]
command = "bun run db:migrate && bun run db:seed"
files = ["drizzle", "src/db/seed.ts"]    # a change to these makes the template out of date
```

Worktrees of the same repository share its templates.

## Config

A `pgwt.toml` (or `.pgwt.toml`, or `.pgwt.json`) in the worktree root. Every key is optional; commit it.

```toml
version = "17"            # Postgres major (17 or 18), or a full version such as "18.7.0"
database = "app"          # created on first start (default "postgres")
user = "postgres"
port = 55432              # a fixed port; by default pgwt derives one from the worktree's path
locale = "C"              # "en_US.UTF-8" sorts like the Debian Docker image; "C" like the Alpine one
idle_timeout = "15m"      # "0" never stops the server
env = ["DATABASE_URL", "TEST_DATABASE_URL"]   # variables `env` and `exec` set
template = "seeded"       # what new worktrees and `reset` start from

[settings]                # Postgres settings from pgwt's allow-list; these override pgwt's defaults
shared_buffers = "64MB"
log_min_duration_statement = 200
```

`settings` takes the Postgres settings that only tune a local server: memory (`shared_buffers`, `work_mem`, …),
connections, timeouts, time zone and date formats, logging verbosity (`log_statement`, `log_min_duration_statement`,
…), the planner (`random_page_cost`, `enable_*`, …), WAL sizes, `shared_preload_libraries` with `pg_stat_statements`
and `auto_explain`, and those two extensions' own settings (`"pg_stat_statements.track" = "all"`). Anything that runs a
command, opens a listener, loads another library or names a file is refused with `config_invalid` and the setting's
name: `listen_addresses`, every `*_command`, `ssl*`, `archive*`, `restore*`, `local_preload_libraries`,
`session_preload_libraries`, `dynamic_library_path`, `log_directory` and the like. A `pgwt.toml` comes with the repo,
so a repo you clone can't make your Postgres run its commands or listen beyond 127.0.0.1. The list is
`ALLOWED_SETTINGS` in `src/settings.ts`, plus every `enable_*` planner switch and the settings of `pg_stat_statements`,
`auto_explain`, `plpgsql` and `pg_trgm`; open an issue for one you need. Dotted names work quoted
(`"auto_explain.log_min_duration" = "1s"`) or unquoted (`auto_explain.log_min_duration = "1s"`, which TOML reads as a
table and pgwt reads back as the dotted name).

pgwt's defaults for a disposable dev server: `fsync=off`, `synchronous_commit=off`, `full_page_writes=off`,
`wal_level=minimal`, `max_wal_senders=0`, `max_wal_size=64MB`, `min_wal_size=32MB`, `autovacuum=off`,
`shared_buffers=16MB`, `max_connections=100`, `timezone=UTC`, `log_timezone=UTC`. Data is created with
`initdb -E UTF8 --locale=C --no-sync`. [Security](#security) lists what pgwt fixes whatever the config says.

Environment variables: `PGWT_PG_VERSION`, `PGWT_PORT` and `PGWT_IDLE_TIMEOUT` override the file; `PGWT_DATA_DIR` and
`PGWT_CACHE_DIR` move pgwt's folders (they follow `XDG_DATA_HOME` and `XDG_CACHE_HOME` by default); `PGWT_PG_BIN`
points at your own Postgres binaries (Homebrew's `postgresql@17/bin`, Postgres.app) instead of downloading them, and
needs `PGWT_PG_BIN_UNCHECKED=1` next to it, because pgwt can't check those against a pinned build (it says so on every
run); `PGWT_NO_WATCH=1` keeps the idle watcher from starting.

## Security

pgwt servers are for development, but other programs on your machine can reach 127.0.0.1 too: another agent's
sandbox, a dev server, a browser page. So pgwt keeps each server to the user who started it:

- **A password of its own.** A new server gets a random 32-character password, stored in
  `~/.local/share/pgwt/instances/<id>/password` (mode 0600) and handed out by `pgwt url`, `env` and `exec`. There's no
  shared default: knowing one server's password, or `postgres`, gets nobody into another. A server made by pgwt
  0.1.0 gets its own on its next start. Set `password` in `pgwt.toml` only when something needs a fixed one, since
  everyone who can read the repo then knows it.
- **TCP needs that password** (`scram-sha-256`), and only on 127.0.0.1. **The unix socket** sits in the instance's own
  `socket` folder; the folder and the socket are 0700, so only your user can open it, which is why it needs no
  password.
- **Settings a client can't keep.** Every start pins, on the server's command line (which outranks
  `postgresql.conf` and `postgresql.auto.conf`): `listen_addresses=127.0.0.1`, pgwt's port and socket folder,
  `unix_socket_permissions=0700`, `archive_mode=off`, pgwt's own `pg_hba.conf`, and on Postgres 17 and later
  `allow_alter_system=off`, which refuses `ALTER SYSTEM`. pgwt also writes `pg_hba.conf` again and empties
  `postgresql.auto.conf` on every start, saying what it cleared. So a client can't move the port, open the socket to
  others, widen the listen address or turn on WAL archiving for the next start.
- **`pgwt.toml` can't run commands**: `settings` is an allow-list (above).
- **The Postgres build is checked before every start** against pinned hashes ([How it works](#how-it-works)).
  `PGWT_PG_BIN` skips that check, so it needs `PGWT_PG_BIN_UNCHECKED=1`.

The server's role is a superuser, as in the Docker image, so whoever logs in can read and write files as your user
(`COPY … TO PROGRAM`). The password is what keeps others out; treat a server's URL like a key.

## CI

The same commands work on GitHub's `ubuntu-latest`, `ubuntu-24.04-arm` and macOS runners, without a service container:

```yaml
- name: Postgres
  run: |
    curl -fsSL https://raw.githubusercontent.com/kacperkwapisz/pgwt/main/install.sh | sh
    echo "$HOME/.local/bin" >> "$GITHUB_PATH"
    "$HOME/.local/bin/pgwt" env --dotenv >> "$GITHUB_ENV"
- run: bun run test
```

`CI=true` (which GitHub sets) turns the idle watcher off; the server runs until the job ends. To skip the download on
every run, cache `~/.cache/pgwt` with `actions/cache`. A service container is still the better choice when CI should
run the exact image production runs.

## How it works

- Postgres builds: zonky's [`embedded-postgres-binaries`](https://github.com/zonkyio/embedded-postgres-binaries)
  from Maven Central, the builds the npm `embedded-postgres` package and the Java `embedded-postgres` library use (the
  macOS ones are EDB's signed builds). They include contrib (`pg_trgm`, `btree_gin`, `pgcrypto`, `uuid-ossp`,
  `hstore`, `citext` and 55 more) and ICU. pgwt pins the SHA-256 of each one it uses and refuses a download that
  doesn't match. They're cached in `~/.cache/pgwt/<version>/<platform>`: about 300 MB unpacked on macOS (universal
  arm64 and x86_64 binaries), 60 MB on Linux. For the versions it pins (17.12.0 and 18.7.0), pgwt also pins the hash
  of every unpacked file and checks the cached build against it before each start, so a cache someone else can write
  (a shared or synced folder) can't swap in a changed `postgres` or library. Another version is checked against what
  your data folder noted when it unpacked it, or, if someone else unpacked it, only against the cache's own note: the first start in a data folder reads every file (0.3–0.5 s for the 300 MB macOS
  build), later ones compare only the files' inodes, sizes and change times with what it noted then (about 10 ms). The
  cache may be read-only.
- One server per worktree: the worktree is `git rev-parse --show-toplevel` (or the current folder outside git).
  Its data goes in `~/.local/share/pgwt/instances/<name>-<hash>/`, and its port is 55000 plus a hash of its path, moved
  to the next free one when taken. Servers are started with `pg_ctl`, so they don't belong to any pgwt process, under a
  file lock, so three `pgwt up` at once give one server.
- Fast new servers: pgwt runs `initdb` once per Postgres version and data folder and clones that folder (or a
  template) for every new worktree.
- Idle stop: `pgwt up` starts one background `pgwt watch` per machine (29 MB). Every minute it counts the client
  connections on each server and stops a server that had none for 15 minutes. It exits when no server runs, so with
  everything stopped no pgwt process is running. There's nothing to install with launchd or systemd.

[`src/README.md`](src/README.md) has the details and the reasons behind each choice.

## Limits

- Not for production. `fsync` is off: after a power cut or an OS crash the data can be corrupt. `pgwt reset` gets a
  clean copy back.
- Contrib extensions only. pgvector, PostGIS, TimescaleDB, pg_cron and other extensions outside Postgres contrib
  aren't in the builds; keep Docker for projects that need them, or point `PGWT_PG_BIN` at a Postgres that has them.
- No `psql`, `pg_dump` or `pg_isready` in the downloaded builds; use your own clients.
- Platforms: macOS and glibc Linux on arm64 and x64. No Windows, and no Alpine (musl) builds yet.
- Sorting: the default `C` locale sorts like the Alpine Docker image. Set `locale` when you depend on the Debian
  image's collation.
- `pgwt status` reports disk as `du` counts it, which counts a clone in full even though it shares its blocks with
  the template.

## Homebrew

Not published yet. The release assets are laid out for a tap: one binary per platform (`pgwt-darwin-arm64`,
`pgwt-darwin-x64`, `pgwt-linux-arm64`, `pgwt-linux-x64`) and a `SHA256SUMS` file, which a formula can point at
directly.

## For agents

[`skills/pgwt/SKILL.md`](skills/pgwt/SKILL.md) teaches a coding agent when to use pgwt in any Postgres project: replacing `docker run
postgres`, wiring `DATABASE_URL`, building templates for seeded test databases, cleaning up and CI. Install it with
`npx skills add kacperkwapisz/pgwt`.

## Development

`bun install`, then `bun run check` (lint, typecheck and the tests, which start real Postgres servers) and
`bun run build` (the four binaries in `dist/`). `bun run bench` measures a built binary.
[`CONTRIBUTING.md`](CONTRIBUTING.md) covers the tests, commit style and releases, and [`CHANGELOG.md`](CHANGELOG.md)
lists what changed in each version. Report security problems privately, as [`SECURITY.md`](SECURITY.md) describes.

## License

MIT, see [`LICENSE.md`](LICENSE.md).
