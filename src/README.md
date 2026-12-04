# How pgwt works

`cli.ts` parses the command line and hands each command (`commands.ts`, `maintenance.ts`) a `Context`: the
environment, the worktree (`paths.ts`), its config (`config.ts`) and a logger that writes to stderr. Everything a
script reads goes to stdout; `--json` turns it into JSON.

## Files on disk

```
~/.cache/pgwt/                       $PGWT_CACHE_DIR, else $XDG_CACHE_HOME/pgwt
  17.12.0/darwin-arm64/{bin,lib,share}   Postgres, unpacked from the zonky jar
  base/17.12.0-<hash>/data           one initdb per version, user, password and locale
~/.local/share/pgwt/                 $PGWT_DATA_DIR, else $XDG_DATA_HOME/pgwt
  instances/<slug>-<hash>/           one per worktree: data/, instance.json, postgres.log, the unix socket
  templates/<repo>/<name>/<key>/     data/ and template.json
  locks/                             flock files: one per instance, ports.lock, watch.lock
  watch.log                          what the idle watcher stopped
```

- **Data lives outside the repo and outside `/tmp`.** Git and agents never see it, and macOS cleans `/tmp`.
- **Ids** are the folder's slug plus 8 hex characters of the SHA-256 of its real path, so two checkouts called `app`
  never share a server. Worktrees of one repo share the repo id (the main checkout, from `git rev-parse
  --git-common-dir`), and with it their templates.

## Binaries (`binaries.ts`, `zip.ts`)

pgwt downloads zonky's `embedded-postgres-binaries` jars from Maven Central, the same builds the npm
`embedded-postgres` package and the Java `io.zonky.test:embedded-postgres` library use. The macOS ones are EDB's
signed builds (universal arm64 + x86_64); all four platforms include contrib (`pg_trgm`, `btree_gin`, `pgcrypto`,
`uuid-ossp`, …) and ICU, and none include `psql` or `pg_isready`.

- The SHA-256 of every jar pgwt resolves a major version to is pinned in `PINNED`. A version that isn't pinned is
  checked against Maven Central's own `.sha256` file and pgwt says so.
- A jar is a zip; `zip.ts` reads the one `.txz` entry (deflate through `node:zlib`) and `tar -xJf` unpacks it, so the
  machine needs only `tar` with xz support (macOS and GitHub's Ubuntu images have it).
- `PGWT_PG_BIN` points at your own `initdb`/`pg_ctl`/`postgres` (Homebrew's `postgresql@17`, Postgres.app) and skips
  the download.

## One server per worktree (`instance.ts`, `server.ts`)

- **Locks:** `flock(2)` through `bun:ffi` (`native.ts`, `lock.ts`). The kernel drops a lock when its process dies, so
  a crashed pgwt never leaves a stale lock. Every change to an instance happens under its lock, so three `pgwt up`
  at once give one server: the first creates it, the others wait and find it running.
- **Creating data:** a clone of the base `initdb` (or of a template), never a fresh `initdb` per worktree. On this Mac
  `initdb` took 1.2–2.2 s on an idle disk and up to 40 s while other work hammered the disk; a clone took ~0.1 s.
- **Ports:** 55000 + (hash of the id mod 4000), then the next free one. "Free" means no other instance recorded it
  (a stopped worktree keeps its port) and nothing listens on it. The port is saved in `instance.json`, so the URL stays
  the same across restarts. If another program took it meanwhile, `up` moves the server and says so.
- **Settings:** `initdb` appends `include_if_exists = 'pgwt.conf'` to `postgresql.conf`, and every start rewrites
  `pgwt.conf` from the defaults, the config's `settings`, the port and the socket folder. Config changes apply on the
  next start, and a plain `pg_ctl start` by hand gets the same settings.
- **Auth** matches the official Docker image: `scram-sha-256` over TCP, `trust` over the unix socket. The password is
  the fixed local one from the config.
- **Locale** defaults to `C`. That's how `postgres:*-alpine` sorts (musl has no collation), which is what the
  projects pgwt replaces run; set `locale = "en_US.UTF-8"` to sort like the Debian image.
- **Start:** `pg_ctl start -W` (so the server belongs to no pgwt process), then poll `postmaster.pid` every 10 ms until
  its status line says `ready`. `pg_ctl -w` polls every 100 ms. **Stop:** `SIGINT` (fast shutdown: clients
  disconnected, clean checkpoint), then poll until the process is gone.
- **The unix socket** sits in the instance folder. macOS limits a socket path to 104 bytes; when the path would be
  longer (a deep `$PGWT_DATA_DIR`), the server listens on TCP only.

## Templates (`templates.ts`, `build.ts`)

A template is a stopped server's data folder. `template build` clones the base into a staging folder, starts it on a
port the kernel picks, runs the command with `DATABASE_URL` set, stops it cleanly and renames the folder into place,
so a half-built template never exists under its key. The key hashes the name, command, Postgres major and the
contents of the files the template lists; a new migration means a new key. `up` and `reset` use the newest template of
that name and warn when its key no longer matches the files.

Clones (`clone.ts`): one `clonefile(2)` call on macOS clones the whole tree (APFS copies nothing until a block
changes); `cp -c -R` would clone the ~1,000–10,000 files one by one. Linux tries `cp -a --reflink=always` (btrfs, XFS,
bcachefs) and falls back to `cp -a`.

## Idle stop (`watch.ts`)

`up` starts one detached `pgwt watch` per machine (per data root) unless one runs, `CI=true` or `PGWT_NO_WATCH` is set.
It holds `locks/watch.lock` for its life; every 60 s it counts client backends on each running server and stops one
that had none for its `idle_timeout` (15 minutes). It exits when no server with a timeout runs, so a machine with
everything stopped runs no pgwt process at all.

Why this design:

- **One watcher, not one per server.** A Bun process costs about 20–30 MB, more than a Postgres server at idle
  (~18 MB). Five per-server watchers would double the memory pgwt exists to save.
- **No launchd or systemd unit.** Nothing to install or uninstall, no root, the same on macOS, Linux and in containers.
  A unit would run all the time; the watcher runs only while a server does. After a reboot no server runs, and the
  next `pgwt up` starts both again.
- **Not checks on each pgwt call alone.** Nothing would stop a server if you never ran pgwt again.

## Errors (`errors.ts`)

Every error pgwt expects is a `PgwtError` with a code from `EXIT_CODES`, and `cli.ts` turns it into the exit code and,
with `--json`, `{"error", "code"}` on stdout. Agents branch on the code, so a code is never renamed; the message can
change. Codes group into a few exit codes by what the caller does next (fix the command, install something, look at
the server, retry the download, rebuild a template, reset the data). A mistyped option (`parseArgs` throws
`ERR_PARSE_ARGS_*`) is `usage`; anything else unexpected is `internal`, exit 1. `errors.test.ts` checks that README's
table lists every code under its exit code.

## Doctor (`doctor.ts`)

`pgwt doctor` reads state and changes nothing: it never downloads, starts a server or a watcher, and the only file it
writes is a probe in the data folder (deleted at once) to prove the folder is writable. "Verified" binaries means the
SHA-256 recorded at install (`.pgwt-sha256`) matches the pinned one and `postgres --version` runs; the jar itself
isn't kept, so pgwt can't hash it again. A failing config doesn't stop the other checks: they run with the defaults.
Exit 1 means a check failed; warnings exit 0, because pgwt still works (a missing download happens on the next `up`,
a taken port moves the server).

## Removing an instance

`pgwt rm` removes the current worktree's instance only, under its lock, and deletes the lock file afterwards (as
`gc` does). Without a terminal it needs `--yes`, so a script that forgot it stops with `confirmation_required` instead of
waiting on a prompt nobody answers.

## CI

`CI=true` turns the watcher off; everything else is the same. `pgwt install` downloads and runs `initdb` up front, so a
workflow can cache `~/.cache/pgwt`.
