import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { dataRoot, type Env } from "./paths.ts";

const InstanceSchema = z.object({
  id: z.string(),
  worktree: z.string(),
  repoRoot: z.string(),
  repoId: z.string(),
  port: z.number().int(),
  version: z.string(),
  user: z.string(),
  password: z.string(),
  database: z.string(),
  idleTimeoutMs: z.number(),
  createdAt: z.string(),
  origin: z.string(),
});

/** What `instance.json` records about a worktree's server. */
export type InstanceMeta = z.output<typeof InstanceSchema>;

/** The files of one instance: `<data root>/instances/<id>/{data,instance.json,postgres.log}` and its lock. */
export function instancePaths(env: Env, id: string) {
  const dir = path.join(dataRoot(env), "instances", id);

  return { dir, data: path.join(dir, "data"), meta: path.join(dir, "instance.json"), log: path.join(dir, "postgres.log"), lock: path.join(dataRoot(env), "locks", `${id}.lock`) };
}

/** Reads an instance's `instance.json`; null when it's missing or unreadable. */
export function readMeta(file: string) {
  try {
    return InstanceSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** Writes an instance's `instance.json`. */
export function writeMeta(file: string, meta: InstanceMeta) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(meta, null, 2)}\n`);
}

/** Every instance under this data root. */
export function listInstances(env: Env) {
  const root = path.join(dataRoot(env), "instances");

  if (!existsSync(root)) return [];

  return readdirSync(root).flatMap((id) => readMeta(path.join(root, id, "instance.json")) ?? []);
}

/** The connection settings of an instance. */
export function connectionOf(meta: InstanceMeta) {
  return { port: meta.port, user: meta.user, password: meta.password, database: meta.database };
}
