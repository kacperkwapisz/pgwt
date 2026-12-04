import { existsSync, mkdirSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { binariesDir, ensureBinaries, installedChecksum, majorOf, PINNED_TREES, PLATFORMS, postgresVersion, resolveVersion, verifyCached } from "./binaries.ts";
import { ConfigFile, loadConfig, type Config } from "./config.ts";
import { inCi, type Context } from "./context.ts";
import { describeError, type ErrorCode } from "./errors.ts";
import { isLocked } from "./lock.ts";
import { instancePaths, listInstances, readMeta } from "./meta.ts";
import { log } from "./output.ts";
import { cacheRoot, dataRoot, type Env, findWorktree, type Worktree } from "./paths.ts";
import { isPortFree } from "./ports.ts";
import { processAlive, readPostmaster, runningServer } from "./server.ts";
import { pickTemplate } from "./templates.ts";
import { watchLock } from "./watch.ts";

/** How a check came out: fine, worth a look, or something that stops pgwt from working. */
export type CheckStatus = "ok" | "warn" | "fail";

/** One line of `pgwt doctor`: what was checked, what was found, and how to fix it (null when nothing needs fixing). */
export type Check = { name: string; status: CheckStatus; message: string; fix: string | null; code: ErrorCode | null };

/** What `pgwt doctor --json` prints: `ok` is false when any check failed. */
export type DoctorReport = { ok: boolean; checks: Check[] };

const ok = (name: string, message: string) => ({ name, status: "ok", message, fix: null, code: null }) satisfies Check;

type Problem = { name: string; message: string; fix: string; code?: ErrorCode };

const warn = (problem: Problem) => ({ ...problem, status: "warn", code: problem.code ?? null }) satisfies Check;
const fail = (problem: Problem) => ({ ...problem, status: "fail", code: problem.code ?? null }) satisfies Check;

const messageOf = (cause: unknown) => describeError(cause).json.error;

const GB = 1024 ** 3;

const platformName = `${process.platform}-${process.arch}`;
const platform = PLATFORMS.find((candidate) => candidate === platformName) ?? null;

function platformCheck(env: Env) {
  if (platform) return ok("platform", `${platformName} has Postgres builds`);

  if (env.PGWT_PG_BIN) return ok("platform", `${platformName} has no Postgres builds, and PGWT_PG_BIN points at your own`);

  return fail({ name: "platform", message: `pgwt has no Postgres build for ${platformName}; it supports ${PLATFORMS.join(", ")}`, fix: "Set PGWT_PG_BIN to a folder with initdb, pg_ctl and postgres", code: "platform_unsupported" });
}

type Loaded = { config: Config; check: Check };

function configCheck(root: string, env: Env) {
  try {
    const config = loadConfig(root, env);

    return { config, check: ok("config", config.file ? `${config.file} is valid` : "No pgwt.toml; using the defaults") } satisfies Loaded;
  } catch (cause) {
    return { config: { ...ConfigFile.parse({}), file: null }, check: fail({ name: "config", message: messageOf(cause), fix: "Fix the file (the Config section of the README lists every key)", code: "config_invalid" }) } satisfies Loaded;
  }
}

async function ownBinariesCheck(config: Config, env: Env) {
  try {
    const binaries = await ensureBinaries(config.version, env, (line) => line);

    return warn({ name: "binaries", message: `Postgres ${binaries.version} from PGWT_PG_BIN (${binaries.bin}), which pgwt doesn't check`, fix: "Unset PGWT_PG_BIN and PGWT_PG_BIN_UNCHECKED to use pgwt's checked builds" });
  } catch (cause) {
    return fail({ name: "binaries", message: messageOf(cause), fix: "Point PGWT_PG_BIN at a folder with initdb, pg_ctl and postgres and set PGWT_PG_BIN_UNCHECKED=1, or unset it to use pgwt's checked builds", code: "binaries_invalid" });
  }
}

function downloadedCheck(version: string, env: Env) {
  if (!platform) return fail({ name: "binaries", message: `No Postgres build for ${platformName}`, fix: "Set PGWT_PG_BIN to your own Postgres binaries", code: "platform_unsupported" });
  const dir = binariesDir(version, platform, env);
  const recorded = installedChecksum(version, env);
  const reinstall = `rm -rf ${dir} && pgwt install ${version}`;

  if (!recorded) return warn({ name: "binaries", message: `Postgres ${version} isn't downloaded yet; the first pgwt up downloads it (14–71 MB)`, fix: `pgwt install ${version}` });
  const pinned = PINNED_TREES.get(version)?.get(platform);

  try {
    verifyCached({ version, platform, env, log });
    postgresVersion(path.join(dir, "bin"));
  } catch (cause) {
    const { json } = describeError(cause);

    return fail({ name: "binaries", message: json.error, fix: reinstall, code: json.code === "internal" ? "binaries_invalid" : json.code });
  }

  return ok("binaries", `Postgres ${version} in ${dir}, ${pinned ? "its files match the pinned ones" : "not pinned; its files match what was unpacked from a download checked against Maven Central's SHA-256"}`);
}

function binariesCheck(config: Config, env: Env) {
  if (env.PGWT_PG_BIN) return ownBinariesCheck(config, env);

  try {
    return downloadedCheck(resolveVersion(config.version), env);
  } catch (cause) {
    return fail({ name: "binaries", message: messageOf(cause), fix: 'Set version in pgwt.toml to "17", "18" or a full version such as "18.7.0"', code: "version_unsupported" });
  }
}

function unpackCheck(env: Env, binaries: Check) {
  if (process.platform !== "linux" || env.PGWT_PG_BIN) return null;
  const missing = ["tar", "xz"].filter((tool) => !Bun.which(tool, { PATH: env.PATH ?? "" }));

  if (missing.length === 0) return ok("unpack", "tar and xz are on your PATH");
  const problem = { name: "unpack", message: `${missing.join(" and ")} missing: pgwt can't unpack a Postgres download`, fix: "apt install xz-utils (Debian, Ubuntu) or dnf install xz (Fedora)", code: "unpack_failed" } satisfies Problem;

  return binaries.status === "ok" ? warn({ ...problem, message: `${problem.message} (only needed for another version)` }) : fail(problem);
}

function psqlCheck(env: Env) {
  const psql = Bun.which("psql", { PATH: env.PATH ?? "" });

  if (psql) return ok("psql", `${psql} (for pgwt psql)`);

  return warn({ name: "psql", message: "psql isn't on your PATH, so pgwt psql won't work; everything else does", fix: "brew install libpq (macOS) or apt install postgresql-client (Debian, Ubuntu)", code: "psql_missing" });
}

function dataDirCheck(env: Env) {
  const root = dataRoot(env);
  const probe = path.join(root, `.doctor-${process.pid}`);

  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(probe, "");
    rmSync(probe);

    return ok("data_dir", `${root} is writable`);
  } catch (cause) {
    return fail({ name: "data_dir", message: `Can't write to ${root}: ${messageOf(cause)}`, fix: `Make ${root} writable, or set PGWT_DATA_DIR to a folder you own` });
  }
}

function existingAncestor(dir: string) {
  let current = dir;

  while (!existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);

  return current;
}

function diskChecks(env: Env) {
  const folders = new Map<number, string>();

  for (const dir of [dataRoot(env), cacheRoot(env)]) {
    const existing = existingAncestor(dir);
    const device = statSync(existing).dev;

    if (!folders.has(device)) folders.set(device, dir);
  }

  return [...folders.values()].map((dir) => {
    const stats = statfsSync(existingAncestor(dir));
    const free = stats.bavail * stats.bsize;
    const message = `${(free / GB).toFixed(1)} GB free on the disk holding ${dir}`;
    const fix = "Free some space: pgwt gc removes data of deleted worktrees and old templates";

    if (free < 256 * 1024 * 1024) return fail({ name: "disk", message, fix });

    return free < 2 * GB ? warn({ name: "disk", message, fix }) : ok("disk", message);
  });
}

function wantedMajor(config: Config, env: Env) {
  try {
    return majorOf(env.PGWT_PG_BIN ? postgresVersion(path.resolve(env.PGWT_PG_BIN)) : resolveVersion(config.version));
  } catch {
    return null;
  }
}

async function stoppedPortCheck(config: Config, port: number) {
  if (await isPortFree(port)) return ok("instance", `Stopped; pgwt up starts it on port ${port}`);

  if (config.port === port) return fail({ name: "instance", message: `Port ${port} (set in ${config.file ?? "PGWT_PORT"}) is used by another program, so the server can't start`, fix: `Stop the program on port ${port} (lsof -i :${port} names it), or pick another port`, code: "port_taken" });

  return warn({ name: "instance", message: `Port ${port} is used by another program; pgwt up moves this server to a free port and its URL changes`, fix: `To keep the URL, stop the program on port ${port} first (lsof -i :${port} names it)` });
}

async function instanceChecks(worktree: Worktree, config: Config, env: Env) {
  const paths = instancePaths(env, worktree.id);
  const meta = readMeta(paths.meta);

  if (!existsSync(paths.dir)) return [ok("instance", `No server for ${worktree.root} yet; pgwt up creates one`)];

  if (!meta || meta.origin === "creating" || !existsSync(path.join(paths.data, "PG_VERSION"))) {
    return [warn({ name: "instance", message: `${paths.dir} holds no complete data folder (an interrupted pgwt up?)`, fix: "pgwt rm --yes, then pgwt up" })];
  }

  const wanted = wantedMajor(config, env);
  const have = majorOf(meta.version);
  const checks: Check[] = [];

  if (wanted !== null && wanted !== have) checks.push(fail({ name: "instance", message: `This worktree's data is Postgres ${have} and the config asks for ${wanted}`, fix: `pgwt reset (discards the data and starts again on ${wanted})`, code: "major_version_mismatch" }));
  const postmaster = readPostmaster(paths.data);

  if (postmaster && processAlive(postmaster.pid)) return [...checks, ok("instance", `Running on port ${postmaster.port} (pid ${postmaster.pid})`)];

  if (postmaster) checks.push(warn({ name: "instance", message: `Stale postmaster.pid: pid ${postmaster.pid} isn't running (Postgres crashed, or the machine restarted)`, fix: `pgwt up replaces it; if Postgres still refuses to start, delete ${path.join(paths.data, "postmaster.pid")}` }));

  return [...checks, await stoppedPortCheck(config, config.port ?? meta.port)];
}

function watcherCheck(env: Env) {
  const running = listInstances(env).filter((meta) => meta.idleTimeoutMs > 0 && runningServer(instancePaths(env, meta.id).data)).length;

  if (inCi(env) || env.PGWT_NO_WATCH) return ok("watcher", "Off (CI or PGWT_NO_WATCH); servers run until pgwt down");

  if (running === 0) return ok("watcher", "No server is running, so no watcher is needed");

  if (isLocked(watchLock(env))) return ok("watcher", `Running; it stops idle servers (${running} running now)`);

  return warn({ name: "watcher", message: `${running} server(s) run but no idle watcher does, so they won't stop on their own`, fix: "pgwt up in any worktree starts it; pgwt down --all stops every server" });
}

function templateCheck(context: Context, name: string) {
  try {
    const picked = pickTemplate(context, name);

    if (!picked) return warn({ name: "template", message: `Template ${name} isn't built${context.config.template === name ? "; pgwt up fails in a worktree without data until it is" : ""}`, fix: `pgwt template build ${name}`, code: "template_missing" });

    if (picked.stale) return warn({ name: "template", message: `Template ${name}'s files changed since it was built (${picked.template.createdAt}); new servers still get the old data`, fix: `pgwt template build ${name}` });

    return ok("template", `Template ${name} is up to date (built ${picked.template.createdAt})`);
  } catch (cause) {
    return warn({ name: "template", message: `Couldn't check template ${name}: ${messageOf(cause)}`, fix: `pgwt template build ${name}` });
  }
}

function templateChecks(context: Context) {
  const names = new Set([...Object.keys(context.config.templates), ...(context.config.template ? [context.config.template] : [])]);

  if (names.size === 0) return [ok("template", "No templates in the config")];

  return [...names].map((name) => templateCheck(context, name));
}

/** Runs every check for the worktree containing `cwd`; never throws for a problem it can describe. */
export async function runDoctor(cwd: string, env: Env) {
  const worktree = findWorktree(cwd);
  const loaded = configCheck(worktree.root, env);
  const { config } = loaded;
  const binaries = await binariesCheck(config, env);
  const context: Context = { env, worktree, config, log };

  const checks = [
    platformCheck(env),
    loaded.check,
    binaries,
    unpackCheck(env, binaries),
    psqlCheck(env),
    dataDirCheck(env),
    ...diskChecks(env),
    ...(await instanceChecks(worktree, config, env)),
    watcherCheck(env),
    ...templateChecks(context),
  ].filter((check) => check !== null);

  return { ok: checks.every((check) => check.status !== "fail"), checks } satisfies DoctorReport;
}

/** `pgwt doctor` as text: one line per check, its fix indented under it, then a count. */
export function doctorText(report: DoctorReport) {
  const lines = report.checks.flatMap((check) => [`${check.status.padEnd(4)}  ${check.name.padEnd(9)}  ${check.message}`, ...(check.fix ? [`${" ".repeat(17)}fix: ${check.fix}`] : [])]);
  const count = (status: CheckStatus) => report.checks.filter((check) => check.status === status).length;

  return [...lines, "", `${count("fail")} failed, ${count("warn")} to look at, ${count("ok")} ok.`].join("\n");
}
