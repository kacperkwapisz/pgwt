---
name: pgwt
description: Postgres for a repo without Docker - one native server per git worktree, started on demand. Use when a task needs a Postgres database (dev server, migrations, tests, DATABASE_URL or TEST_DATABASE_URL), when a repo's docs or compose file run Postgres in Docker, when tests need a seeded database, or when setting up Postgres in GitHub Actions.
---

# pgwt: a Postgres server per worktree

`pgwt` runs a real Postgres 17 or 18 server for the git worktree you're in, on 127.0.0.1 and a port derived from the
worktree's path. Its data lives in `~/.local/share/pgwt`, outside the repo, and is disposable. Commands print to
stdout what a script needs and notes to stderr; add `--json` to any command when you parse its output.

## 1. Decide whether pgwt fits

```
Does the task need Postgres?
├── No → don't start one.
└── Yes
    ├── Does the project need an extension outside Postgres contrib (pgvector, PostGIS, TimescaleDB, pg_cron)?
    │   └── Yes → keep its Docker image. pgwt's builds ship contrib only (pg_trgm, btree_gin, pgcrypto, uuid-ossp, hstore, citext …).
    ├── Does CI pin a production image on purpose (the AGENTS.md or workflow says so)?
    │   └── Yes → pgwt for local work, leave CI as it is.
    └── Otherwise → pgwt.
```

Check it's installed with `pgwt --version`. If it isn't, install it (the script checks the release's SHA-256):
`curl -fsSL https://raw.githubusercontent.com/kacperkwapisz/pgwt/main/install.sh | sh`.

## 2. Give the project its database

Pick the first that fits:

1. **One command needs the database:** `pgwt exec -- bun run test`. It starts the server, sets the URL variables and
   leaves the server running. Nothing is written anywhere.
2. **Several commands in one shell:** `eval "$(pgwt env)"`, then run them.
3. **A tool reads one variable:** `TEST_DATABASE_URL=$(pgwt url) bun run test`.
4. **A dev server reads `.env.local`:** `pgwt env --dotenv >> .env.local` once. The URL stays the same for this
   worktree, so the line stays valid; another worktree gets its own.

Read the URL from pgwt every time. Never type a port: each worktree has a different one, and a second worktree with
a copied port talks to the first worktree's database.

When the project expects names or settings, write a `pgwt.toml` at the repo root and commit it (it's config, like a
compose file):

```toml
version = "17"                                # match production's major
database = "app"                              # created on first start; default "postgres"
env = ["DATABASE_URL", "TEST_DATABASE_URL"]   # variables exec and env set
```

`[settings]` takes only settings that tune a local server (memory, connections, timeouts, logging, the planner); pgwt
refuses anything that runs commands, listens beyond 127.0.0.1, loads libraries other than `pg_stat_statements` and
`auto_explain`, or names files, with `config_invalid` and the setting's name. Don't try to work around that.

Replacing Docker: change the repo's docs (AGENTS.md, README) from `docker run … postgres` to the pgwt command, give
`pgwt.toml` the database name the old URL used, and remove the container only when the user agrees.

## 3. Seeded databases: templates

When tests or a dev server need migrations and seed data, build them once into a template and clone it per worktree
(about 0.2 s, instead of migrating every time):

```toml
template = "seeded"                           # new worktrees and `pgwt reset` start from it

[templates.seeded]
command = "bun run db:migrate && bun run db:seed"
files = ["drizzle", "src/db/seed.ts"]         # a change here makes the template out of date
```

- `pgwt template build seeded` after adding a migration or changing the seed. pgwt warns on `up` when the files
  changed since the build; it keeps using the old template until you rebuild.
- `pgwt reset` gives this worktree a clean copy. Use it instead of dropping tables by hand.
- Per-test databases inside one server keep working as on any Postgres: `CREATE DATABASE t1 TEMPLATE app`.

## 4. Clean up

- At the end of a task, `pgwt rm --yes` in each worktree whose database you created: it stops the server and deletes
  its data, and it's safe to repeat (`{"removed": false}` the second time). Always pass `--yes`: without a terminal
  to ask in, `rm` refuses.
- Use `pgwt down` instead when the user will keep working in that worktree's database: it stops the server and keeps
  the data. A watcher stops servers idle for 15 minutes anyway; `down` frees the memory now.
- After removing a worktree, `pgwt gc` lists the data it left; `pgwt gc --yes` deletes it. Run `--yes` when the user
  asked for cleanup or the worktrees listed are ones you removed.
- `pgwt reset` discards this worktree's data. Reset data that tests or you created; ask before resetting a database
  the user has been working in.
- Never copy a data folder into the repo or commit one; `pgwt status` shows where each lives.

## 5. CI (GitHub Actions)

```yaml
- name: Postgres
  run: |
    curl -fsSL https://raw.githubusercontent.com/kacperkwapisz/pgwt/main/install.sh | sh
    echo "$HOME/.local/bin" >> "$GITHUB_PATH"
    "$HOME/.local/bin/pgwt" env --dotenv >> "$GITHUB_ENV"
- run: bun run test
```

This replaces a `services: postgres:` block on `ubuntu-latest`, `ubuntu-24.04-arm` and macOS runners. `CI=true`
turns the idle watcher off. Cache `~/.cache/pgwt` to skip the download (14–71 MB per Postgres version).

## Gotchas

- `pgwt psql` needs `psql` on PATH (`brew install libpq`, `apt install postgresql-client`); pgwt's Postgres has only
  the server. A test or script can use any client library with the URL.
- The server runs with `fsync=off` and the `C` locale (sorts like the Alpine Docker image). Set `locale =
  "en_US.UTF-8"` in `pgwt.toml` when the project relies on the Debian image's sort order.
- Test timeouts while the machine's load average is far above its core count come from the load, not pgwt: check
  `uptime` before treating them as regressions.

## When a command fails

Run `pgwt doctor --json`. Each entry in `checks` has a `status` (`ok`, `warn`, `fail`) and, for a problem, a `fix`
to run or show the user. With `--json`, a failing command prints `{"error": "…", "code": "…"}`; branch on `code`,
not on the message:

| `code` (exit) | Do this |
|---|---|
| `major_version_mismatch` (7) | The data is from another Postgres major than `pgwt.toml` asks for. `pgwt reset` discards it; ask first if the user's data is in it |
| `template_missing`, `template_command_failed`, `template_version_mismatch` (6) | `pgwt template build NAME`; fix the command if it failed |
| `download_failed`, `checksum_mismatch`, `unpack_failed` (5) | Check the network and retry once. A checksum mismatch means the download isn't the pinned build: stop and tell the user. `unpack_failed` on Linux: `apt install xz-utils` |
| `port_taken`, `start_failed`, `initdb_failed`, `stop_failed` (4) | Read `pgwt logs` and `pgwt doctor`; a fixed `port` in `pgwt.toml` may clash with another program |
| `ports_exhausted` (4) | `pgwt gc --yes` frees the ports of deleted worktrees |
| `psql_missing`, `platform_unsupported`, `binaries_invalid` (3) | Install `psql`, or point `PGWT_PG_BIN` at working Postgres binaries (with `PGWT_PG_BIN_UNCHECKED=1`) |
| `usage`, `unknown_command`, `config_invalid`, `confirmation_required` (2) | Fix the command or `pgwt.toml`; `rm` needs `--yes` |
| `lock_timeout`, `copy_failed`, `internal` (1) | `lock_timeout`: another pgwt is still working on the same server; check `ps` for a stuck one. Otherwise show the user the message |
