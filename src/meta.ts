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
  password: z.string().default(""),
  database: z.string(),
  idleTimeoutMs: z.number(),
  createdAt: z.string(),
  origin: z.string(),
});

/** What `instance.json` records about a worktree's server. */
export type InstanceMeta = z.output<typeof InstanceSchema>;

/**
 * The files of one instance: `<data root>/instances/<id>/{data,instance.json,password,postgres.log}` and its lock.
 * `password` (0600) sits next to `instance.json` (`passwordFile`).
 */
export function instancePaths(env: Env, id: string) {
  const dir = path.join(dataRoot(env), "instances", id);

  return { dir, data: path.join(dir, "data"), meta: path.join(dir, "instance.json"), log: path.join(dir, "postgres.log"), lock: path.join(dataRoot(env), "locks", `${id}.lock`) };
}

/** The file next to an instance's `instance.json` that holds its password, readable only by this user. */
export function passwordFile(metaFile: string) {
  return path.join(path.dirname(metaFile), "password");
}

/** The password stored for an instance, or null when it has none of its own yet (made before pgwt 0.2.0, or being created). */
export function storedPassword(metaFile: string) {
  const file = passwordFile(metaFile);

  return existsSync(file) ? readFileSync(file, "utf8").trim() || null : null;
}

/**
 * Reads an instance's `instance.json` and its password; null when it's missing or unreadable. An instance from before
 * 0.2.0 has its password in `instance.json` instead, until its next start gives it one of its own.
 */
export function readMeta(file: string) {
  try {
    const meta = InstanceSchema.parse(JSON.parse(readFileSync(file, "utf8")));

    return { ...meta, password: storedPassword(file) ?? meta.password };
  } catch {
    return null;
  }
}

/** Stores an instance's password in `password`, readable only by this user. */
export function writePassword(metaFile: string, password: string) {
  mkdirSync(path.dirname(metaFile), { recursive: true });
  writeFileSync(passwordFile(metaFile), `${password}\n`, { mode: 0o600 });
}

/**
 * Writes an instance's `instance.json`. The password stays out of it once the instance has a `password` file
 * (`writePassword`); one from before 0.2.0 keeps its old one there until its next start.
 */
export function writeMeta(file: string, meta: InstanceMeta) {
  const { password, ...rest } = meta;

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(existsSync(passwordFile(file)) ? rest : { ...rest, password }, null, 2)}\n`);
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
