import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";

import { withLock } from "./lock.ts";
import { connectionOf, instancePaths, listInstances, type InstanceMeta } from "./meta.ts";
import type { Env } from "./paths.ts";
import { connectionUrl, runningServer, stopServer } from "./server.ts";

/** Resident memory in KB of each process, and each process's children, from one `ps` call. */
export function processTable() {
  const run = spawnSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8" });
  const rss = new Map<number, number>();
  const children = new Map<number, number[]>();
  const rows = run.stdout.split("\n").map((line) => line.trim().split(/\s+/u).map(Number));

  for (const [pid, ppid, kb] of rows) {
    if (pid !== undefined && ppid !== undefined && kb !== undefined && !Number.isNaN(pid)) {
      rss.set(pid, kb);
      children.set(ppid, [...(children.get(ppid) ?? []), pid]);
    }
  }

  return { rss, children };
}

/** Bytes of resident memory of a process and all its descendants (shared memory counts once per process). */
export function treeRss(pid: number, table = processTable()) {
  const pending = [pid];
  let kb = 0;

  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    kb += table.rss.get(current) ?? 0;
    pending.push(...(table.children.get(current) ?? []));
  }

  return kb * 1024;
}

/** Bytes a folder takes on disk, as `du` counts them (an APFS clone counts in full though it shares blocks). */
export function diskUsage(dir: string) {
  if (!existsSync(dir)) return 0;
  const run = spawnSync("du", ["-sk", dir], { encoding: "utf8" });

  return Number(run.stdout.split(/\s/u)[0] ?? 0) * 1024;
}

/** One line of `pgwt status`. */
export type InstanceStatus = InstanceMeta & { running: boolean; pid: number | null; rssBytes: number; diskBytes: number; worktreeExists: boolean; url: string };

/** The state of every instance on this machine. */
export function statusAll(env: Env) {
  const table = processTable();

  return listInstances(env).map((meta) => {
    const server = runningServer(instancePaths(env, meta.id).data);

    const status: InstanceStatus = Object.assign(meta, {
      running: server !== null,
      pid: server?.pid ?? null,
      rssBytes: server ? treeRss(server.pid, table) : 0,
      diskBytes: diskUsage(instancePaths(env, meta.id).dir),
      worktreeExists: existsSync(meta.worktree),
      url: connectionUrl(connectionOf(meta)),
    });

    return status;
  });
}

/** Stops an instance if it runs and deletes its folder and lock; false when there was no folder to delete. */
export async function removeInstance(env: Env, id: string) {
  const paths = instancePaths(env, id);

  const existed = await withLock(paths.lock, async () => {
    if (!existsSync(paths.dir)) return false;
    await stopServer(paths.data);
    rmSync(paths.dir, { recursive: true, force: true });

    return true;
  });

  rmSync(paths.lock, { force: true });

  return existed;
}
