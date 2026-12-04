import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { majorOf } from "./binaries.ts";
import type { TemplateSpec } from "./config.ts";
import type { Context } from "./context.ts";
import { dataRoot, type Env, shortHash } from "./paths.ts";

const TemplateSchema = z.object({
  name: z.string(),
  key: z.string(),
  repoId: z.string(),
  repoRoot: z.string(),
  command: z.union([z.string(), z.array(z.string())]),
  files: z.array(z.string()),
  version: z.string(),
  user: z.string(),
  password: z.string().optional(),
  database: z.string(),
  createdAt: z.string(),
  buildMs: z.number(),
});

/** What `template.json` records about a built template. */
export type TemplateMeta = z.output<typeof TemplateSchema>;

/** A built template and the folder holding its `data`. */
export type StoredTemplate = TemplateMeta & { dir: string; dataDir: string };

/** `<data root>/templates/<repo id>`: the templates of one repository, shared by its worktrees. */
export function repoTemplatesDir(env: Env, repoId: string) {
  return path.join(dataRoot(env), "templates", repoId);
}

/** Reads the template stored in `dir`; null when there is none. */
export function readTemplate(dir: string) {
  try {
    const meta = TemplateSchema.parse(JSON.parse(readFileSync(path.join(dir, "template.json"), "utf8")));
    const stored: StoredTemplate = Object.assign(meta, { dir, dataDir: path.join(dir, "data") });

    return stored;
  } catch {
    return null;
  }
}

const subfolders = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith(".") && statSync(path.join(dir, name)).isDirectory()) : []);

/** Built templates, newest first: one repository's, or with `repoId` null every repository's. */
export function listTemplates(env: Env, repoId: string | null) {
  const root = path.join(dataRoot(env), "templates");
  const repos = repoId ? [repoId] : subfolders(root);
  const found = repos.flatMap((repo) => subfolders(path.join(root, repo)).flatMap((name) => subfolders(path.join(root, repo, name)).flatMap((key) => readTemplate(path.join(root, repo, name, key)) ?? [])));

  return found.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const IGNORED_FOLDERS = new Set(["node_modules", ".git"]);

/** The files (relative to `root`) that a template's `files` globs match; a folder name means everything in it. */
export function globFiles(root: string, patterns: string[]) {
  const files = new Set<string>();

  for (const pattern of patterns) {
    const full = path.join(root, pattern);
    const glob = existsSync(full) && statSync(full).isDirectory() ? `${pattern.replace(/\/+$/u, "")}/**` : pattern;

    for (const file of new Bun.Glob(glob).scanSync({ cwd: root, onlyFiles: true, dot: true })) {
      if (!file.split(path.sep).some((part) => IGNORED_FOLDERS.has(part))) files.add(file);
    }
  }

  return [...files].toSorted();
}

/**
 * A template's key: a hash of its name, command, Postgres major version and the contents of its files. A change to any
 * of them (a new migration, say) gives a new key, so the stored template is out of date.
 */
export function templateKey(context: Context, name: string, spec: TemplateSpec) {
  const { root } = context.worktree;
  const files = globFiles(root, spec.files).map((file) => [file, createHash("sha256").update(readFileSync(path.join(root, file))).digest("hex")]);

  return shortHash(JSON.stringify({ name, command: spec.command, major: majorOf(context.config.version), files }), 12);
}

/** The newest template named `name` for this repository, and whether its key matches the files as they are now. */
export function pickTemplate(context: Context, name: string) {
  const all = listTemplates(context.env, context.worktree.repoId).filter((template) => template.name === name);
  const spec = context.config.templates[name];
  const key = spec ? templateKey(context, name, spec) : null;
  const chosen = all.find((template) => template.key === key) ?? all[0];

  if (!chosen) return null;

  return { template: chosen, stale: key !== null && chosen.key !== key };
}

/** Removes templates: every key of `name` for this repository, or only `key`. Returns what it removed. */
export function removeTemplates(context: Context, name: string, key: string | null) {
  const matching = listTemplates(context.env, context.worktree.repoId).filter((template) => template.name === name && (key === null || template.key === key));

  for (const template of matching) rmSync(template.dir, { recursive: true, force: true });

  return matching;
}
