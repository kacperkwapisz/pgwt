import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { SQL } from "bun";

import { pinnedSettings, type Pins } from "./config.ts";
import { PgwtError } from "./errors.ts";
import type { Env } from "./paths.ts";

/** What `postmaster.pid` says about a running server. */
export type PostmasterState = { pid: number; port: number; status: string };

/** Parses a data folder's `postmaster.pid`; null when there is none. */
export function readPostmaster(dataDir: string) {
  const file = path.join(dataDir, "postmaster.pid");

  if (!existsSync(file)) return null;
  const lines = readFileSync(file, "utf8").split("\n");
  const pid = Number(lines[0]);

  if (!Number.isInteger(pid) || pid <= 0) return null;

  return { pid, port: Number(lines[3]), status: (lines[7] ?? "").trim() } satisfies PostmasterState;
}

function isZombie(pid: number) {
  if (process.platform !== "linux") return false;

  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /su, "").startsWith("Z");
  } catch {
    return false;
  }
}

/**
 * True when process `pid` runs. A zombie counts as gone: in a container without an init, nobody reaps a postmaster
 * that `pg_ctl` left behind, and it stays a zombie after it exits.
 */
export function processAlive(pid: number) {
  try {
    process.kill(pid, 0);

    return !isZombie(pid);
  } catch (cause) {
    return cause instanceof Error && "code" in cause && cause.code === "EPERM";
  }
}

/** The running postmaster's state, or null when the server is stopped (a stale `postmaster.pid` counts as stopped). */
export function runningServer(dataDir: string) {
  const state = readPostmaster(dataDir);

  return state && processAlive(state.pid) ? state : null;
}

function logTail(logFile: string) {
  if (!existsSync(logFile)) return "";

  return readFileSync(logFile, "utf8").trimEnd().split("\n").slice(-8).join("\n");
}

/** Options for `initdb`. */
export type InitOptions = { bin: string; dataDir: string; user: string; password: string; locale: string; env: Env };

/**
 * Creates a data folder with `initdb`: UTF-8, the given locale, no fsync, password auth over TCP and trust over the
 * unix socket (as the official Docker image does), and a `postgresql.conf` that includes `pgwt.conf`.
 */
export function initdb(options: InitOptions) {
  const pwfile = `${options.dataDir}.pwfile`;

  writeFileSync(pwfile, `${options.password}\n`, { mode: 0o600 });

  try {
    const args = ["-D", options.dataDir, "-U", options.user, `--pwfile=${pwfile}`, "--auth-host=scram-sha-256", "--auth-local=trust", "-E", "utf8", `--locale=${options.locale}`, "--no-sync", "--no-instructions"];
    const run = spawnSync(path.join(options.bin, "initdb"), args, { encoding: "utf8", env: { ...options.env, TZ: "UTC", LC_ALL: "C" } });

    if (run.status !== 0) throw new PgwtError("initdb_failed", `initdb failed:\n${run.stderr.trim() || run.stdout.trim()}`);
  } finally {
    spawnSync("rm", ["-f", pwfile]);
  }

  const conf = path.join(options.dataDir, "postgresql.conf");

  writeFileSync(conf, `${readFileSync(conf, "utf8")}\n# Settings from pgwt (pgwt.toml), rewritten on every start\ninclude_if_exists = 'pgwt.conf'\n`);
}

/** A password nobody can guess: 32 URL-safe characters (192 random bits), so it needs no quoting in a URL. */
export function randomPassword() {
  return randomBytes(24).toString("base64url");
}

/** What `prepareData` fixes in a data folder before a start. */
export type PrepareOptions = { dataDir: string; socketDir: string; log: (line: string) => void };

const HBA = `# Written by pgwt on every start: a password over TCP, and over the unix socket, whose folder only this user opens, none
local all all trust
host all all 127.0.0.1/32 scram-sha-256
host all all ::1/128 scram-sha-256
`;

/**
 * Puts back what a client may have changed in a stopped server's data folder: `pg_hba.conf` is pgwt's again, and
 * `postgresql.auto.conf` (what `ALTER SYSTEM` writes) is emptied, with a note naming what it held. The socket folder
 * is made and closed to everyone but this user.
 */
export function prepareData(options: PrepareOptions) {
  const { dataDir, socketDir, log } = options;
  const auto = path.join(dataDir, "postgresql.auto.conf");
  const held = existsSync(auto) ? readFileSync(auto, "utf8").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#")) : [];

  if (held.length > 0) log(`postgresql.auto.conf had settings from ALTER SYSTEM (${held.map((line) => line.split("=")[0]?.trim()).join(", ")}); pgwt cleared them. Put the ones pgwt allows in pgwt.toml instead.`);
  writeFileSync(auto, "");
  writeFileSync(path.join(dataDir, "pg_hba.conf"), HBA, { mode: 0o600 });

  if (socketDir) {
    mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    chmodSync(socketDir, 0o700);
  }
}

/** Options for `setPassword`. */
export type PasswordOptions = { bin: string; dataDir: string; user: string; password: string; env: Env };

/**
 * Sets `user`'s password in a stopped server's data folder with Postgres in single-user mode, which listens nowhere,
 * so no client can connect with the old password meanwhile. About 0.1 s; done when a server is created.
 */
export function setPassword(options: PasswordOptions) {
  const statement = `ALTER ROLE "${options.user}" PASSWORD '${options.password.replaceAll("'", "''")}'\n`;
  const run = spawnSync(path.join(options.bin, "postgres"), ["--single", "-D", options.dataDir, "-c", "archive_mode=off", "postgres"], { input: statement, encoding: "utf8", env: { ...options.env, TZ: "UTC", LC_ALL: "C" } });
  const output = `${run.stdout}${run.stderr}`.replaceAll(options.password, "***");

  if (run.status !== 0 || /\bERROR:/u.test(output)) throw new PgwtError("start_failed", `Couldn't set the server's password:\n${output.trim()}`);
}

const shellWord = (text: string) => `'${text.replaceAll("'", String.raw`'\''`)}'`;

/** The `-c name=value` options that pin `pinnedSettings` on the server's command line (pg_ctl runs it through `sh`). */
export function pinnedOptions(pins: Pins) {
  return pinnedSettings(pins).map(([name, value]) => `-c ${shellWord(`${name}=${value}`)}`).join(" ");
}

const POLL_MS = 10;

/** Options for `startServer`. */
export type StartOptions = { bin: string; dataDir: string; logFile: string; pins: Pins; timeoutMs?: number };

/**
 * Starts the server with `pg_ctl` (so it outlives this process) and waits until `postmaster.pid` says it accepts
 * connections. Polls every 10 ms instead of `pg_ctl -w`'s 100 ms. `pinnedSettings` go on the command line, which wins
 * over every config file, `postgresql.auto.conf` (`ALTER SYSTEM`) included.
 */
export async function startServer(options: StartOptions) {
  const { bin, dataDir, logFile, pins, timeoutMs = 60_000 } = options;
  const started = spawnSync(path.join(bin, "pg_ctl"), ["start", "-D", dataDir, "-l", logFile, "-o", pinnedOptions(pins), "-W", "-s"], { encoding: "utf8" });

  if (started.status !== 0) throw new PgwtError("start_failed", `pg_ctl start failed: ${started.stderr.trim()}\n${logTail(logFile)}`);
  const deadline = Date.now() + timeoutMs;
  let seenPid = false;

  while (Date.now() < deadline) {
    const state = readPostmaster(dataDir);

    if (state && processAlive(state.pid)) {
      seenPid = true;

      if (state.status === "ready") return state;
    } else if (seenPid) {
      throw new PgwtError("start_failed", `Postgres stopped while starting. The end of its log (${logFile}):\n${logTail(logFile)}`);
    }

    await Bun.sleep(POLL_MS);
  }

  throw new PgwtError("start_failed", `Postgres didn't accept connections within ${timeoutMs / 1000} s. The end of its log (${logFile}):\n${logTail(logFile)}`);
}

/**
 * Stops the server with a fast shutdown (clients disconnected, a clean checkpoint) and waits until it's gone: the
 * process has exited, or it removed `postmaster.pid`, which it does last (as `pg_ctl stop` waits for).
 */
export async function stopServer(dataDir: string, timeoutMs = 60_000) {
  const state = runningServer(dataDir);

  if (!state) return false;
  process.kill(state.pid, "SIGINT");
  const deadline = Date.now() + timeoutMs;

  while (processAlive(state.pid) && existsSync(path.join(dataDir, "postmaster.pid"))) {
    if (Date.now() > deadline) throw new PgwtError("stop_failed", `Postgres (pid ${state.pid}) didn't stop within ${timeoutMs / 1000} s`);
    await Bun.sleep(POLL_MS);
  }

  return true;
}

/** Connection settings for a server. */
export type Connection = { port: number; user: string; password: string; database: string };

/** A `postgresql://` URL for a server on 127.0.0.1. */
export function connectionUrl(connection: Connection) {
  const user = encodeURIComponent(connection.user);
  const password = encodeURIComponent(connection.password);

  return `postgresql://${user}:${password}@127.0.0.1:${connection.port}/${encodeURIComponent(connection.database)}`;
}

/** Runs `work` with a one-connection client, then closes it. */
export async function withClient<T>(connection: Connection, work: (sql: SQL) => Promise<T>) {
  const sql = new SQL({ hostname: "127.0.0.1", port: connection.port, username: connection.user, password: connection.password, database: connection.database, max: 1, connectionTimeout: 5 });

  try {
    return await work(sql);
  } finally {
    await sql.close({ timeout: 0 });
  }
}

/** The number of client connections, not counting the one asking. */
export function clientCount(connection: Connection) {
  return withClient(connection, async (sql) => {
    const [row] = await sql`select count(*)::int as count from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()`;

    return Number(row?.count ?? 0);
  });
}

/** Creates `database` unless it exists. */
export async function ensureDatabase(connection: Connection) {
  if (connection.database === "postgres") return;
  await withClient({ ...connection, database: "postgres" }, async (sql) => {
    const rows = await sql`select 1 from pg_database where datname = ${connection.database}`;

    if (rows.length === 0) await sql.unsafe(`create database "${connection.database}"`);
  });
}
