import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ensureBase } from "./base.ts";
import { ensureBinaries, majorOf } from "./binaries.ts";
import { cloneDir, type CloneMethod } from "./clone.ts";
import { renderSettings } from "./config.ts";
import type { Context } from "./context.ts";
import { PgwtError } from "./errors.ts";
import { withLock } from "./lock.ts";
import { connectionOf, instancePaths, listInstances, readMeta, storedPassword, writeMeta, writePassword, type InstanceMeta } from "./meta.ts";
import { dataRoot, type Env, socketDirFor } from "./paths.ts";
import { allocatePort, isPortFree } from "./ports.ts";
import { connectionUrl, ensureDatabase, prepareData, randomPassword, runningServer, setPassword, startServer, stopServer } from "./server.ts";
import { pickTemplate, type StoredTemplate } from "./templates.ts";

/** What `up` did: found the server running, started it, or created its data first. */
export type UpState = "running" | "started" | "created";

/** The result of `up` and `reset`. */
export type UpResult = { meta: InstanceMeta; url: string; state: UpState; ms: number; clone: CloneMethod | null };

function templateFor(context: Context, name: string | undefined) {
  if (!name) return null;
  const picked = pickTemplate(context, name);

  if (!picked) throw new PgwtError("template_missing", `No template named ${name} for this repository yet; build it with pgwt template build ${name}`);

  if (picked.stale) context.log(`Template ${name} is out of date (its files changed); using ${picked.template.key} from ${picked.template.createdAt}. Run pgwt template build ${name} to refresh it.`);

  return picked.template;
}

async function createData(context: Context, dataDir: string, template: StoredTemplate | null) {
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(path.dirname(dataDir), { recursive: true });

  const binaries = await ensureBinaries(context.config.version, context.env, context.log);

  if (template) {
    if (majorOf(template.version) !== majorOf(binaries.version)) {
      throw new PgwtError("template_version_mismatch", `Template ${template.name} is Postgres ${majorOf(template.version)} and this worktree runs ${majorOf(binaries.version)}; rebuild it with pgwt template build ${template.name}`);
    }

    return { clone: cloneDir(template.dataDir, dataDir), version: template.version, origin: `template:${template.name}@${template.key}`, user: template.user };
  }

  return { clone: cloneDir(await ensureBase(context, binaries), dataDir), version: binaries.version, origin: "initdb", user: context.config.user };
}

function ensurePassword(context: Context, meta: InstanceMeta, data: { bin: string; fresh: boolean }) {
  const paths = instancePaths(context.env, meta.id);
  const stored = storedPassword(paths.meta);
  const wanted = context.config.password ?? stored ?? randomPassword();

  meta.password = wanted;

  if (wanted === stored && !data.fresh) return;
  setPassword({ bin: data.bin, dataDir: paths.data, user: meta.user, password: wanted, env: context.env });
  writePassword(paths.meta, wanted);
  writeMeta(paths.meta, meta);
}

async function start(context: Context, meta: InstanceMeta, freshData: boolean) {
  const paths = instancePaths(context.env, meta.id);
  const binaries = await ensureBinaries(context.config.version, context.env, context.log);

  meta.version = binaries.version;

  if (!(await isPortFree(meta.port))) {
    if (context.config.port === meta.port) throw new PgwtError("port_taken", `Port ${meta.port} (set in ${context.config.file ?? "PGWT_PORT"}) is used by another program`);
    const taken = new Set(listInstances(context.env).map((other) => other.port));
    const port = await allocatePort(meta.id, taken);

    context.log(`Port ${meta.port} is used by another program, so this worktree's server moves to ${port}. Update any URL you copied.`);
    meta.port = port;
    writeMeta(paths.meta, meta);
  }

  const pins = { port: meta.port, socketDir: socketDirFor(paths.dir, meta.port), dataDir: paths.data, major: majorOf(binaries.version) };

  writeFileSync(path.join(paths.data, "pgwt.conf"), renderSettings(context.config, pins));
  prepareData({ dataDir: paths.data, socketDir: pins.socketDir, log: context.log });
  ensurePassword(context, meta, { bin: binaries.bin, fresh: freshData });
  await startServer({ bin: binaries.bin, dataDir: paths.data, logFile: paths.log, pins });
}

function freshMeta(context: Context, port: number) {
  const { worktree, config } = context;

  return { id: worktree.id, worktree: worktree.root, repoRoot: worktree.repoRoot, repoId: worktree.repoId, port, version: config.version, user: config.user, password: "", database: config.database, idleTimeoutMs: config.idle_timeout, createdAt: new Date().toISOString(), origin: "creating" } satisfies InstanceMeta;
}

async function create(context: Context, template: StoredTemplate | null) {
  const { env, worktree, config } = context;
  const paths = instancePaths(env, worktree.id);

  const port = config.port ?? (await withLock(path.join(dataRoot(env), "locks", "ports.lock"), async () => {
    const taken = new Set(listInstances(env).filter((other) => other.id !== worktree.id).map((other) => other.port));
    const chosen = await allocatePort(worktree.id, taken);

    writeMeta(paths.meta, freshMeta(context, chosen));

    return chosen;
  }));

  try {
    const made = await createData(context, paths.data, template);
    const meta: InstanceMeta = { ...freshMeta(context, port), version: made.version, user: made.user, origin: made.origin };

    writeMeta(paths.meta, meta);

    return { meta, clone: made.clone };
  } catch (cause) {
    rmSync(paths.dir, { recursive: true, force: true });
    throw cause;
  }
}

async function existingMeta(context: Context) {
  const paths = instancePaths(context.env, context.worktree.id);
  const meta = readMeta(paths.meta);

  if (!meta || meta.origin === "creating" || !existsSync(path.join(paths.data, "PG_VERSION"))) return null;
  const wanted = majorOf((await ensureBinaries(context.config.version, context.env, context.log)).version);
  const have = majorOf(meta.version);

  if (wanted !== have) throw new PgwtError("major_version_mismatch", `This worktree's data is Postgres ${have} and ${context.config.file ?? "the config"} asks for ${wanted}. Run pgwt reset to start over on ${wanted} (the data is discarded).`);

  return Object.assign(meta, { idleTimeoutMs: context.config.idle_timeout, port: context.config.port ?? meta.port, worktree: context.worktree.root });
}

async function upLocked(context: Context, startedAt: number) {
  const paths = instancePaths(context.env, context.worktree.id);
  const existing = await existingMeta(context);
  const { meta, clone } = existing ? { meta: existing, clone: null } : await create(context, templateFor(context, context.config.template));

  const finish = (state: UpState) => {
    writeMeta(paths.meta, meta);

    return { meta, url: connectionUrl(connectionOf(meta)), state, ms: Math.round(performance.now() - startedAt), clone } satisfies UpResult;
  };

  const running = runningServer(paths.data);

  if (running) {
    if (running.port !== meta.port) context.log(`The server still runs on port ${running.port}; run pgwt down, then pgwt up, to move it to ${meta.port}`);
    meta.port = running.port;

    return finish("running");
  }

  await start(context, meta, !existing);

  if (!existing) await ensureDatabase(connectionOf(meta));

  return finish(existing ? "started" : "created");
}

/**
 * Makes sure this worktree's server runs, under the instance's lock so concurrent calls are safe. Creates the data
 * on first use (from the config's template when it has one, else `initdb`), then starts it with `pg_ctl`.
 */
export function up(context: Context) {
  const startedAt = performance.now();

  return withLock(instancePaths(context.env, context.worktree.id).lock, () => upLocked(context, startedAt), { onWait: () => context.log("Waiting for another pgwt working on this worktree") });
}

/** Stops this worktree's server; false when it wasn't running. */
export function down(env: Env, id: string) {
  const paths = instancePaths(env, id);

  return withLock(paths.lock, () => stopServer(paths.data));
}

async function recreate(context: Context, previous: InstanceMeta, template: StoredTemplate | null) {
  const made = await createData(context, instancePaths(context.env, previous.id).data, template);
  const meta: InstanceMeta = { ...previous, version: made.version, user: made.user, database: context.config.database, origin: made.origin, idleTimeoutMs: context.config.idle_timeout, createdAt: new Date().toISOString() };

  return { meta, clone: made.clone };
}

async function resetLocked(context: Context, from: string | null, startedAt: number) {
  const paths = instancePaths(context.env, context.worktree.id);
  const template = templateFor(context, from ?? context.config.template);
  const previous = readMeta(paths.meta);

  await stopServer(paths.data);
  const { meta, clone } = previous && previous.origin !== "creating" ? await recreate(context, previous, template) : await create(context, template);

  await start(context, meta, true);
  await ensureDatabase(connectionOf(meta));
  writeMeta(paths.meta, meta);

  return { meta, url: connectionUrl(connectionOf(meta)), state: "created", ms: Math.round(performance.now() - startedAt), clone } satisfies UpResult;
}


/** Throws away this worktree's data and starts again from `from` (a template name), the config's template, or `initdb`. */
export function reset(context: Context, from: string | null) {
  const startedAt = performance.now();

  return withLock(instancePaths(context.env, context.worktree.id).lock, () => resetLocked(context, from, startedAt));
}
