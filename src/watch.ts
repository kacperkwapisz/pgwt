import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync } from "node:fs";
import path from "node:path";

import { parseDuration } from "./config.ts";
import { inCi } from "./context.ts";
import { holdLock, isLocked, withLock } from "./lock.ts";
import { connectionOf, instancePaths, listInstances, type InstanceMeta } from "./meta.ts";
import { dataRoot, type Env } from "./paths.ts";
import { clientCount, runningServer, stopServer } from "./server.ts";

/** The lock the one watcher per machine (per data root) holds while it runs. */
export function watchLock(env: Env) {
  return path.join(dataRoot(env), "locks", "watch.lock");
}

/** How often the watcher checks for clients: `PGWT_WATCH_INTERVAL`, default 60 s. */
export function watchInterval(env: Env) {
  return env.PGWT_WATCH_INTERVAL ? parseDuration(env.PGWT_WATCH_INTERVAL) : 60_000;
}

/** The command that runs this pgwt: the compiled binary, or Bun with the entry script during development. */
export function selfCommand() {
  return Bun.main.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, Bun.main];
}

/**
 * Starts the idle watcher in the background unless one runs already, pgwt runs in CI, or `PGWT_NO_WATCH` is set.
 * The watcher is a detached `pgwt watch`, so it outlives the command that started it.
 */
export function ensureWatcher(env: Env) {
  if (inCi(env) || env.PGWT_NO_WATCH || isLocked(watchLock(env))) return false;
  const [file = process.execPath, ...args] = selfCommand();
  const child = spawn(file, [...args, "watch"], { detached: true, stdio: "ignore", env });

  child.unref();

  return true;
}

/** Why `watch` returned. */
export type WatchEnd = "already-running" | "nothing-running";

type Idle = Map<string, { pid: number; since: number }>;

type Watched = { meta: InstanceMeta; pid: number };

const countOrUnknown = (meta: InstanceMeta) => clientCount(connectionOf(meta)).catch(() => -1);

function stopIfStillIdle(env: Env, meta: InstanceMeta) {
  const paths = instancePaths(env, meta.id);

  return withLock(paths.lock, async () => ((await countOrUnknown(meta)) === 0 ? stopServer(paths.data) : false), { timeoutMs: 1000 }).catch(() => false);
}

async function check(env: Env, watched: Watched, idle: Idle) {
  const { meta, pid } = watched;
  const clients = await countOrUnknown(meta);
  const seen = idle.get(meta.id);

  if (clients !== 0) {
    idle.delete(meta.id);

    return null;
  }

  if (seen?.pid !== pid) {
    idle.set(meta.id, { pid, since: Date.now() });

    return null;
  }

  if (Date.now() - seen.since < meta.idleTimeoutMs) return null;
  idle.delete(meta.id);

  return (await stopIfStillIdle(env, meta)) ? `stopped ${meta.id} (${meta.worktree}) after ${Math.round((Date.now() - seen.since) / 1000)} s without clients` : null;
}

function runningServers(env: Env) {
  return listInstances(env).filter((meta) => meta.idleTimeoutMs > 0).flatMap((meta) => {
    const server = runningServer(instancePaths(env, meta.id).data);

    return server ? [{ meta, pid: server.pid } satisfies Watched] : [];
  });
}

/**
 * The idle watcher: every interval, counts client connections on each running server and stops one with none for
 * its idle timeout (default 15 minutes). Exits when no server runs, so it costs nothing while everything is stopped.
 */
export async function watch(env: Env) {
  const fd = holdLock(watchLock(env));

  if (fd === null) return "already-running" satisfies WatchEnd;
  mkdirSync(dataRoot(env), { recursive: true });
  const logFile = path.join(dataRoot(env), "watch.log");
  const log = (line: string) => appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  const idle: Idle = new Map();
  const interval = watchInterval(env);

  log(`watching (pid ${process.pid}, every ${interval} ms)`);

  try {
    for (let running = runningServers(env); running.length > 0; running = runningServers(env)) {
      for (const watched of running) {
        const stopped = await check(env, watched, idle);

        if (stopped) log(stopped);
      }

      await Bun.sleep(interval);
    }

    log("no server running; exiting");

    return "nothing-running" satisfies WatchEnd;
  } finally {
    closeSync(fd);
  }
}
