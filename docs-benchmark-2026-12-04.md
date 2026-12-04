# Local Postgres for Atlas: Docker (A) vs native embedded-postgres (B)

Measured 4 Dec 2026, 11:38–13:05, on an Apple M3 Pro (11 cores, 18 GB), macOS 27.2.1, OrbStack 2.2.5 (VM: 5 GiB, 11 CPUs, Docker 29.8.2), Bun 1.4.5.

- **A:** `postgres:17-alpine@sha256:f9cf3e1f…d73` (the pin in `scripts/smoke-images.sh`; PostgreSQL 17.12), `docker run --rm -d -p 127.0.0.1:<port>:5432 -e POSTGRES_PASSWORD=postgres <image> -c fsync=off`.
- **B:** `embedded-postgres@17.12.0-beta.19` + `@embedded-postgres/darwin-arm64@17.12.0-beta.19` (PostgreSQL 17.12, same minor as A), installed with Bun in `/tmp/pg-bench`. Settings: `shared_buffers=16MB max_connections=30 fsync=off synchronous_commit=off full_page_writes=off wal_level=minimal max_wal_senders=0 autovacuum=off listen_addresses=127.0.0.1`, socket in the data dir, initdb with `--encoding=UTF8 --locale=en_US.UTF-8 --no-sync --auth=scram-sha-256`, user `postgres` / password `postgres`, so the URL is the same as A's.

## Read this first: the machine was busy

Other agents were working on this Mac the whole time: Docker builds, other Postgres containers (`atlas-sup-pg`, `habit-dev-db`, three buildkit containers), browsers and other `bun test` runs. The 1-minute load average ran from **8 to 174** (on 11 cores), and the Atlas repo moved from `e5cdd7f` to `299ff94` to `c4104b7` while I worked (other agents merged main; the test-template hash stayed `a9828db081de075c` from the first full run onwards, so every A/B suite run used the same templates). I recorded the load before every measurement and ran A and B alternately so both saw similar conditions. Even so:

- Start times and memory are solid. They are short operations, repeated, with clear gaps between A and B.
- **Test-suite wall times are dominated by the load.** The same variant ranged from 112 s to 364 s. All A and B failures except two kinds (below) were 5-second test or hook timeouts at load > 50. I don't claim a speed winner for a fresh server. The template-clone variant is the exception: it is consistently faster because it skips the template build.
- Docker could not be fully stopped, because the other projects' containers were running. VM-level memory numbers are therefore "with 5 other containers in the VM", and the OrbStack Helper's RSS swung between 381 MB and 2.07 GB on its own during the session, so it cannot attribute a single container.

## Summary table (medians; n and spread in the sections below)

| | A: Docker / OrbStack | B: native embedded-postgres |
|---|---|---|
| **Cold start: never run before** | Image present: n/a. Pull: 115.2 MB compressed in 9 layers, downloaded in 4.4 s (extraction not measured) | `bun install` with an empty cache: **3.9 s** (299 MB unpacked). First initdb+start with binaries not yet read: **2.4 s** (n=1) |
| **Fresh instance (new data) → `pg_isready`** | New container (initdb inside): **8.2 s** (n=6, 6.8–29.0 s; 28 s at load 35–62). With `POSTGRES_INITDB_ARGS=--no-sync`: **4.5 s** (n=3) | Library `initialise()+start()`: **1.5 s** (n=3). `initdb` + `pg_ctl`: **1.75 s** |
| **Warm start (existing data) → `pg_isready`** | `docker start` of a stopped container: **1.9 s** (n=3) | `pg_ctl start`: **0.11 s**. Library `start()`: **0.16 s** (n=3) |
| **New instance from a template** | n/a | `clonefile(2)` on the dir + start: **0.17 s** (empty template), **0.25 s** (migrated + all 7 test templates). `cp -c -R` + start: 0.54 s / **4.4 s** |
| **Stop** | `docker stop`: **1.4–1.7 s** | SIGINT: **20–70 ms**. `pg_ctl stop -m fast -w`: **~120 ms** (it polls) |
| **Idle RAM, 1 instance** | Container: **17.9 MiB** (docker stats), 95.6 MB cgroup `memory.current` incl. page cache. Plus the VM: ~1.5 GB used inside the 5 GiB VM, Helper RSS 0.4–2.0 GB (shared with other projects) | **18.1 MB** RSS over 5 processes (14.3 MiB phys_footprint). Add 18–30 MB if the library's `start()` keeps a Bun process alive |
| **Idle RAM, 5 instances** | **94.6 MiB** (docker stats sum), 158 MB cgroup sum; VM used +136 MB (n=1, noise ±50 MB); plus the VM as above | **90.0 MB** RSS (5 × 18.0 MB), ~72 MB footprint. No VM |
| **Idle CPU, 60 s** | 223 ms in the container (cgroup), plus the VM's own | < 10 ms (below `ps` resolution) |
| **RAM under the test suite** | docker stats peak **318 MiB** (310–362, n=5); cgroup `memory.peak` 734 MB incl. page cache | RSS sum over the server tree: peak **883 MB** (712–1083, n=8), sample median ~240 MB. This over-counts: every backend's RSS includes the 21–24 MB shared segment again (up to 46 processes). The largest single process was 51 MB |
| **Server CPU over a suite run** | **210 s** (111–226, cgroup `usage_usec`) + the VM's overhead (OrbStack Helper CPU during A runs: median 392 s, against 215 s of background during B runs) | **161 s** fresh initdb (161–178), **144 s** from the clone (136–158), user+sys from `/usr/bin/time -l` on the postmaster |
| **Disk per instance** | Fresh 38.4 MB; after the suite 254–273 MB (anonymous volume in the VM, deleted by `--rm`). Image: 416 MB once, shared | Fresh 39.6 MB. After the suite 256–273 MB (fresh initdb). Clone of the 269 MB template: **0 bytes private** at creation, **97 MB private** after a full suite (`du` reports 291 MB because it can't see sharing). Binaries 298 MB per install, but Bun clones them from its cache (0 private bytes in the project) |
| **Test suite: wall time and result** | 5 runs: 204 s (2 timeouts), 301 s (11), 364 s (12), 302 s (16), **112 s (3208/3208 pass)**. Median **301 s** | Fresh initdb, `max_connections=30`: 121 s, **18 fail** (26 "too many clients", 1 timezone). With 100 and host timezone: 151 s (1 fail: timezone), 346 s (36), 306 s (9). With 100 and UTC: 249 s (2 timeouts), **166 s (3208/3208)**. Median of the 5 runs at 100: **249 s**. **From the clone with prebuilt templates (UTC): 118 s, 97 s, 125 s, all 3208/3208**, median **118 s** |
| **Template build step of the suite** | 8–50 s (median 18 s) | 10–79 s (median 42 s) fresh. **0.4 s** from the clone |
| **pg_trgm / btree_gin** | PASS (1.6 / 1.3) | PASS (1.6 / 1.3); multi-column GIN (bigint + trigram) index used |
| **`CREATE DATABASE x TEMPLATE y`** | PASS | PASS, plus the suite's 7 templates and per-test copies |
| **Advisory locks across 2 connections** | PASS | PASS (second session blocked for 202 ms until the first unlocked) |
| **Differences found** | none | 1. `max_connections=30` is too low for `TEST_WORKERS=4` (observed up to 46 server processes) 2. initdb takes the Mac's timezone (`Europe/Berlin`); A's is `UTC`, and one test depends on it |

## What failed or needed workarounds

1. **`max_connections=30` breaks the suite.** B-1 had 18 failures, 26 log lines of `FATAL: sorry, too many clients already` (53300). The sampled server tree reached 35–46 processes (about 5 are background processes). Workaround: `max_connections=100`, Postgres's default and what A runs with. 64 would probably do but I didn't test it. The connection slots cost little: the shared segment grew from 21 MB to 24 MB.
2. **Timezone.** initdb writes the host's zone (`timezone = 'Europe/Berlin'`) into `postgresql.conf`, while the Docker image's is `UTC`. `src/sources/ksef-purchases/sync.test.ts` ("makes documents of the recorded purchases…") failed in every B run with host time (`2026-12-03T04:12:15.961+01:00` vs the expected `…03:12:15.961+00:00`). Workaround: `-c timezone=UTC -c log_timezone=UTC` (or `TZ=UTC` during initdb). With it, B passed 3208/3208.
3. **The Bun postinstall.** `bun add` reported "Blocked 1 postinstall" (`@embedded-postgres/darwin-arm64`: `node scripts/hydrate-symlinks.js`). For 17.12.0-beta.19 on darwin-arm64, `native/pg-symlinks.json` is `[]`, so the script does nothing. I didn't trust or run it, and initdb and start worked. Other platform packages may ship symlinks: either add them to `trustedDependencies` or pass `autoRehydrateSymlinks: true`.
4. **The library ties the server to the Node/Bun process.** `start()` spawns `postgres` as a child and registers an `exit-hook` that stops it, and prints a "SYNCHRONOUS TERMINATION NOTICE" on `process.exit`. A server that outlives a command needs a process kept alive (+18–30 MB) or the bundled `pg_ctl`. The package has only `initdb`, `pg_ctl` and `postgres`, no `psql` or `pg_isready`. I used Homebrew's 18.4 clients.
5. **A's fresh start is mostly initdb's fsync.** In one traced run, "syncing data to disk" took 10.1 s of 12.1 s, because the entrypoint's initdb runs without `--no-sync` and the VM's disk was busy with other containers. `-c fsync=off` doesn't cover initdb. `-e POSTGRES_INITDB_ARGS=--no-sync` cut the median from 7.4 s to 4.5 s in the same conditions.
6. **`cp -c -R` is slow for a data dir.** It clones the 10,800 files one by one: 2.0–7.4 s for the migrated template. One `clonefile(2)` call on the directory took 105–502 ms for the same tree (a 10-line C helper; I checked the result with `diff -r`).
7. **The default WAL settings double the template's size.** Since PG 15, `CREATE DATABASE … TEMPLATE` defaults to `STRATEGY=WAL_LOG`, so building the 8 test templates left 344 MB of WAL in a 547 MB template. A checkpoint doesn't shrink it, because segments recycled into the future stay on disk. Building with `max_wal_size=64MB min_wal_size=32MB` from the start gave 269 MB (64 MB of WAL).
8. **Under load both setups fail with 5-second timeouts.** Test and `beforeAll` timeouts made up all other failures. At load 55–116, A failed 2–16 tests per run and B 2–36. B-2, at load 88, also lost 194 tests to hook timeouts in whole files. These follow the load, not the server.
9. **Not measured:** a truly cold page cache (that needs `sudo purge`, and sudo asks for a password); pulling the image through Docker (I didn't delete the shared image other agents use, and only timed the registry download); Docker fully stopped (other projects' containers were running); a deduplicated memory number for B under load (both RSS and phys_footprint count the shared segment once per process, and per-process `vmmap` was out of scope).

## How each number was measured

- **Ready time:** `ready.ts` starts the command, then runs `pg_isready -q -h 127.0.0.1 -p <port> -t 1` every 10 ms. The time is from spawn to the first exit 0. For A that covers `docker run -d` or `docker start`, the entrypoint and the port forward. For B it covers Bun startup plus initdb plus start (library), `initdb` + `pg_ctl start` (raw), or the clone + `pg_ctl start`. Three rounds, A and B alternating within a round; median reported. Load at each sample: 23–62.
- **Stop:** wall time of `docker stop` (the image's STOPSIGNAL is SIGINT). For B: SIGTERM to the library's holder (or SIGINT to the postmaster) until the postmaster pid is gone, or `pg_ctl stop -m fast -w`.
- **Idle RAM, B:** 15 s after start, the sum of `ps -o rss` over the postmaster and its descendants, plus `footprint -p` per process (phys_footprint, what Activity Monitor shows). Three fresh starts, median.
- **Idle RAM, A:** 15 s after start, `docker stats --no-stream` MemUsage (which excludes inactive page cache), the cgroup's `memory.current` and `memory.stat` (anon/file), and five samples 1 s apart before and after the start of the OrbStack Helper's RSS and footprint and of the VM's used memory (`MemTotal − MemAvailable` from `/proc/meminfo`, which shows the whole VM). Three rounds; for 5 instances, one round.
- **Under load:** a sampler every 2 s during the suite: the B tree's RSS and process count, or for A docker stats plus `memory.current`, and the Helper's RSS. At the end, A's cgroup `memory.peak` and `cpu.stat usage_usec` delta. For B the postmaster ran under `/usr/bin/time -l`, so its user+sys includes every backend it reaped. The Helper's CPU time came from `ps -o time` before and after.
- **Suite:** exactly `cd perier-atlas && TEST_WORKERS=4 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:56160/postgres bun tools/temp-home.ts bun src/db/prepare-test-templates.test-utils.ts bun test --no-env-file --parallel=4`, against a fresh server each run. Results come from Bun's summary (`N pass`, `N fail`, `Ran N tests`); wall time is the whole command, template build included.
- **Disk:** `du -sk` of the data dir. `privsize` sums `ATTR_CMNEXT_PRIVATESIZE` (APFS blocks not shared with any clone) and `st_blocks` over every file. Checked on a 20 MB file: 0 private bytes after cloning, 4 KB after appending 2 bytes. For A, `du` inside the container on `/var/lib/postgresql/data` (an anonymous volume, so `docker ps -s` shows only 221 kB).
- **Compatibility:** `compat.ts` with postgres-js from the Atlas repo, against A and B. It creates both extensions, a multi-column GIN index (checks the planner uses it with seqscan off), `CREATE DATABASE x TEMPLATE y` (checks the rows and extensions are copied), `pg_try_advisory_lock` from two sessions plus a blocking lock released after 200 ms, and a transaction-level lock.
- **Restart cost (B, item 6):** on a clone of the migrated template at load 26: clean stop 113–117 ms, restart 95–105 ms. After `kill -9` of the postmaster (crash recovery replays WAL): 127–162 ms (n=3). Checking for idle clients (`select count(*) from pg_stat_activity where backend_type='client backend'`) through `psql` took 39–40 ms warm.

## Recommendation

**Use B for local development and local test runs, configured as below. Keep A in CI.**

Why B locally:
- Starts are 10–20× faster: 0.1–0.25 s against 1.9 s warm and 4.5–8 s fresh. That's what makes lazy start and idle stop practical: a stopped server costs nothing and comes back before a person notices.
- Idle RAM per instance is the same (~18 MB). B's gain is dropping the VM, worth 0.4–2 GB of Helper RSS and ~1.5 GB used inside the VM. **That only happens when no other project needs Docker.** Today five other containers keep the VM running, so moving Atlas alone saves Atlas's containers (≈18 MB idle, ≈320 MiB under test), not the VM.
- APFS clones make "a fresh database per worktree, already migrated, with test templates" cost 0.25 s and 0 bytes. The suite from such a clone ran in 97–125 s with all 3208 tests passing, against a 301 s median for A. Most of that win comes from the prebuilt templates, which a long-lived Docker container would also keep. The clone adds that a new worktree, or a `reset`, gets them in a quarter of a second.

Why A stays in CI: it is the production image (Alpine/musl, UTC, pinned digest), CI runners are Linux without APFS, and `.github/workflows/check.yml` already caches the template names. Keeping CI on A also checks that B's settings haven't drifted from production.

Settings B needs beyond the brief: `max_connections=100`, `timezone=UTC` and `log_timezone=UTC`, `max_wal_size=64MB` and `min_wal_size=32MB`, and `clonefile(2)` on the directory instead of `cp -c -R`. Drive the binaries with `pg_ctl`, not the library's `start()`.

## A reusable tool and SKILL.md: one tuned native Postgres per worktree

### What it does
One Postgres server per worktree, started on first use, stopped when idle, with data copied from a migrated template by an APFS clone (a reflink on Linux).

### CLI sketch (`pgwt`)
```
pgwt up [--wait]        # start this worktree's server if needed (clone from the template if it has no data); prints the URL
pgwt url [--db NAME]    # print the URL; starts the server lazily (so `TEST_DATABASE_URL=$(pgwt url)` just works)
pgwt down               # pg_ctl stop -m fast
pgwt reset [--from T]   # down, remove the data dir, clone the template again, up (~0.25 s)
pgwt status [--all]     # port, pid, data dir, size (logical/private), idle minutes; --all lists every worktree's server
pgwt template build     # build or refresh the template: initdb, migrate, run the repo's template hook (Atlas: prepare-test-templates)
pgwt template list|prune
pgwt gc                 # remove data dirs whose worktree no longer exists (asks first)
pgwt psql [args]        # psql against this worktree's server
```
- **Identity:** `id = sha256(realpath(git rev-parse --show-toplevel))[:12]`, and the repo key comes from the main worktree's path (`git rev-parse --git-common-dir`).
- **Port:** `55000 + (hash(id) mod 4000)`, probed for a free port and saved in a registry (`~/.local/state/pgwt/registry.json`, guarded with `flock`), so the port stays put across restarts and two worktrees never share one. An explicit `PGWT_PORT` wins.
- **Data dir:** `~/.local/share/pgwt/<repo-key>/<id>/data`, outside the worktree (so git and agents never see it) and outside `/tmp`, which macOS clears. The socket goes in the data dir. A log file sits next to it.
- **Templates:** `~/.local/share/pgwt/<repo-key>/templates/<hash>/`, keyed by a hash the repo provides (Atlas: migrations and seed code, the same one `testTemplateNames()` uses). A `.pgwt.toml` in the repo names the commands: `migrate = "bun --no-env-file src/db/migrate.ts"`, `templates = "bun tools/temp-home.ts bun src/db/prepare-test-templates.test-utils.ts"`, `hash = "bun src/db/prepare-test-templates.test-utils.ts --names"`. When the hash changes, `up` uses the old template and prints a note, and `template build` makes the new one. Build the template under a lock and rename it into place when done (the pattern `build()` already uses for Atlas's test templates).

### Config defaults (`postgresql.auto.conf` in the template, overridable in `.pgwt.toml`)
```
listen_addresses=127.0.0.1   unix_socket_directories=<data dir>   port=<derived>
shared_buffers=16MB  max_connections=100  timezone=UTC  log_timezone=UTC
fsync=off  synchronous_commit=off  full_page_writes=off  wal_level=minimal  max_wal_senders=0
autovacuum=off  max_wal_size=64MB  min_wal_size=32MB
initdb: --encoding=UTF8 --locale=en_US.UTF-8 --no-sync --auth=scram-sha-256 -U postgres (password "postgres", local only)
```
Warn when `fsync=off` data survives a crash: after `kill -9` it recovered in 130 ms here, but after an OS crash the data may be corrupt, and `reset` is the answer. The data is disposable by design.

### Lazy start and idle stop
- `url`/`up` take a per-worktree `flock`, check `postmaster.pid` and `pg_isready`, and otherwise run `pg_ctl start -w`. Measured: 0.1 s warm, 0.25 s from a clone.
- Idle stop: `up` starts one detached watcher per server (or a single launchd agent for all of them). Every 60 s it counts client backends in `pg_stat_activity` (40 ms) and runs `pg_ctl stop -m fast` after N idle minutes (default 15). A restart costs ~0.1 s, so the timeout can be short. Without a watcher (CI, `--no-watch`), the server runs until `down`.
- Binaries: install once, per Postgres major version, from `@embedded-postgres/<platform>@17.x` (or point at Homebrew `postgresql@17`), checked to match production's major.minor. No Node process holds the server.

### CI behaviour
- `CI=true` means: no watcher, no registry, a free random port, data dir under `$RUNNER_TEMP`, and `pgwt down` at the end. For Atlas, keep A (the pinned image) in CI. pgwt in CI makes sense only for repos without a production image to match.
- The template dir can be cached between runs (`actions/cache` keyed on the template hash, as `tools/test-templates.sh` does for the names today).

### Linux equivalent of APFS clones
- btrfs, XFS with `reflink=1`, bcachefs: `cp -a --reflink=always tpl data` (or the `FICLONE` ioctl per file; Linux has no single-call directory clone, so expect a per-file cost like `cp -c -R`).
- ZFS: `zfs snapshot` + `zfs clone` per instance, if the data root is a dataset.
- ext4 and anything else: `cp -a --reflink=auto` falls back to a plain copy. That's 269 MB per instance for Atlas's template (or 40 MB from the initdb-only template, with migrations run after).
- Detect support once (`cp --reflink=always` on a probe file) and report it in `pgwt status`.

### SKILL.md contents (for agents)
- **When:** any task that needs a database for this worktree (dev server, migrations, `bun run test`). Run `TEST_DATABASE_URL=$(pgwt url) bun run test`, and never `docker run` Postgres for this repo.
- **Commands:** `up/url/down/reset/status`, and what each costs (numbers above).
- **Rules:** never share a server between worktrees; never commit or copy the data dir into the repo; `reset` instead of hand-cleaning databases; `template build` after adding a migration if tests are slow; the password is the fixed local one, never a real secret; `down` your server when the task ends (the watcher does it anyway).
- **Gotchas:** timezone is UTC like production; `max_connections` is 100 because `TEST_WORKERS=4` needs ~45; under heavy machine load the suite's 5 s timeouts fail on both setups, so check the load before treating them as regressions; CI uses the Docker image.
- **Atlas changes it would need** (not made; the repo stays read-only here): the `AGENTS.md` lines that say `docker run … postgres:17-alpine` become `pgwt url`, and a `.pgwt.toml` names the migrate, template and hash commands above.

## Files
Only this report is left in `/tmp/pg-bench`. The scripts, logs, data dirs, templates, `node_modules` and Bun cache entries this benchmark created were deleted afterwards, along with every container, server and volume it started.
