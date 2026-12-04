# How pgwt works

`cli.ts` parses the command line and hands each command (`commands.ts`, `maintenance.ts`) a `Context`: the
environment, the worktree (`paths.ts`), its config (`config.ts`) and a logger that writes to stderr. Everything a
script reads goes to stdout; `--json` turns it into JSON.

## Files on disk

```
~/.cache/pgwt/                       $PGWT_CACHE_DIR, else $XDG_CACHE_HOME/pgwt; may be read-only
  17.12.0/darwin-arm64/{bin,lib,share}   Postgres, unpacked from the zonky jar, with .pgwt-sha256 and .pgwt-tree
~/.local/share/pgwt/                 $PGWT_DATA_DIR, else $XDG_DATA_HOME/pgwt
  base/17.12.0-<hash>/data           one initdb per version, user and locale
  verified/17.12.0-<platform>.json   the build's tree hash and the fingerprint of its files when it last matched
  instances/<slug>-<hash>/           one per worktree: data/, instance.json, password (0600), postgres.log, socket/ (0700)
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
- **Every start checks the cached build again** (`verify.ts`), because the cache may be shared, synced or filled by
  someone else, and `.pgwt-sha256` only says what was downloaded, not what's on disk now. `PINNED_TREES` pins the
  `treeHash` of each pinned jar once unpacked: every folder, link target and file (its SHA-256 and owner-execute bit),
  in name order. Hashing all of it costs 0.3–0.5 s for the 300 MB macOS build (measured 2026-12-04 on an M-series Mac
  at load 80), too slow for every `up`, so the first check in a data folder notes the tree and a fingerprint of the
  files (name, inode, size, mode, modification and change time) in `verified/`, and later starts only compare the
  fingerprint (about 10 ms). Changing a file's contents or replacing it changes its change time or inode, and only the
  kernel sets change times, so a matching fingerprint means nothing changed. The note lives in the data folder, which
  is the user's own; whoever can write it can change their servers anyway. A version pgwt doesn't pin is checked against the tree the data folder noted when it unpacked it
  (`verified/<build>.tree`), else, with a note, against the cache's `.pgwt-tree`, which only someone trusting the cache
  can rely on. A build that changes while it's being hashed is refused too; what's left is the moment between the
  check and `pg_ctl` starting it, which only a cache nobody else writes closes. `bun tools/tree-hashes.ts` prints `PINNED_TREES` for a new pin.
- **The base `initdb` lives in the data folder**, not the cache: it's cloned into every new server and nothing checks
  it, so it has to come from a folder only the user writes. The cache then holds only checked binaries and works
  read-only (a cache another program fills for several users).
- `PGWT_PG_BIN` points at your own `initdb`/`pg_ctl`/`postgres` (Homebrew's `postgresql@17`, Postgres.app) and skips
  the download and every check, so it needs `PGWT_PG_BIN_UNCHECKED=1` beside it, and pgwt logs that the build is
  unchecked on every use. Hashing a Homebrew prefix on every start would be slow and match nothing pinned, and a
  variable that quietly swaps the binaries is what a repository's `.envrc` or another program could set.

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
  `pgwt.conf` from the defaults, the config's `settings` and `pinnedSettings`. `settings` is an allow-list
  (`settings.ts`): a `pgwt.toml` arrives with whatever repository you clone, and Postgres settings can run commands
  (`archive_command`, `restore_command`, `ssl_passphrase_command`), load code (`*_preload_libraries`,
  `dynamic_library_path`), write files where they say (`log_directory`) or listen on the network (`listen_addresses`),
  and a superuser on a reachable server can run any command (`COPY … TO PROGRAM`). The list keeps what tunes a local
  server and nothing else; values with control characters are refused too, since `postgresql.conf` can't quote a line
  break. TOML reads an unquoted `auto_explain.log_min_duration` as a table, so `config.ts` folds one level of tables
  back into dotted names before the check. Config changes apply on the next start, and a plain `pg_ctl start` by hand
  gets the same settings.
- **Pinned settings** (`pinnedSettings` in `config.ts`): the listen address, port, socket folder,
  `unix_socket_permissions=0700`, `archive_mode=off`, `hba_file` and on 17+ `allow_alter_system=off` go on the
  server's command line as `-c` options (`pg_ctl -o`, shell-quoted, since `pg_ctl` runs it through `sh`), which
  outrank `postgresql.conf` and `postgresql.auto.conf`. A client that ran `ALTER SYSTEM` (before 17, or on a server
  from an older pgwt) or rewrote `postgresql.conf` with `COPY … TO` could otherwise move the port, open the socket to
  everyone with trust login, or turn on archiving with a command of its own for every later start. `prepareData` also
  empties `postgresql.auto.conf` (logging what it held, so a surprise is visible) and writes `pg_hba.conf` again
  before each start; both cost a file write. This doesn't stop a superuser from writing files as the user, so it
  isn't a boundary against a client already logged in; it keeps what a session changes from outliving the session.
- **Auth:** `scram-sha-256` over TCP, `trust` over the unix socket, whose folder (`<instance>/socket`) and socket are
  0700, so only this user opens it. Every server has its own random password (`randomPassword`, 192 bits, URL-safe so
  it needs no quoting), stored in `<instance>/password` (0600) and kept out of `instance.json`. Other programs on the
  machine reach 127.0.0.1 too (another agent's sandbox on the same Mac), and a shared default password would let them
  into every server. The base `initdb` gets a random password that's forgotten at once; `setPassword` sets the
  instance's own with Postgres in single-user mode (`postgres --single`, about 0.06–0.12 s measured on an M-series
  Mac) before its first start. Single-user mode listens nowhere, so there's no moment when a known password works,
  and it needs no socket, which a deep `$PGWT_DATA_DIR` doesn't have. It runs only when the data is new or reset,
  when the config's `password` changed, or once for an instance from pgwt 0.1.0 (whose `instance.json` still holds
  `postgres`), so a normal `up` doesn't pay for it. `reset` keeps the password, so the URL stays the same. A template
  build sets a random password the same way, and `template.json` no longer records one.
- **Locale** defaults to `C`. That's how `postgres:*-alpine` sorts (musl has no collation), which is what the
  projects pgwt replaces run; set `locale = "en_US.UTF-8"` to sort like the Debian image.
- **Start:** `pg_ctl start -W` (so the server belongs to no pgwt process), then poll `postmaster.pid` every 10 ms until
  its status line says `ready`. `pg_ctl -w` polls every 100 ms. **Stop:** `SIGINT` (fast shutdown: clients
  disconnected, clean checkpoint), then poll until the process is gone.
- **The unix socket** sits in the instance's `socket` folder. macOS limits a socket path to 104 bytes; when the path
  would be longer (a deep `$PGWT_DATA_DIR`), the server listens on TCP only.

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
