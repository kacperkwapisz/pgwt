import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { SQL } from "bun";

const repoRoot = path.resolve(import.meta.dirname, "..");
const cli = path.join(repoRoot, "src", "cli.ts");

/** What a `pgwt` run printed and how it exited. */
export type CliRun = { code: number; stdout: string; stderr: string };

/** A sandbox for one test file: its own data folder, the shared binary cache, and folders that act as worktrees. */
export type Sandbox = {
  root: string;
  env: Record<string, string>;
  run: (cwd: string, args: string[], extraEnv?: Record<string, string>) => Promise<CliRun>;
  json: <T>(cwd: string, args: string[], extraEnv?: Record<string, string>) => Promise<T>;
  repo: (name: string) => string;
  worktree: (repo: string, name: string) => string;
  cleanup: () => Promise<void>;
};

function git(cwd: string, args: string[]) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });

  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
}

/** Creates a sandbox; call `cleanup` in `afterAll` so no server outlives the tests. */
export function createSandbox() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "pgwt-test-")));

  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? root,
    PGWT_DATA_DIR: path.join(root, "data"),
    PGWT_CACHE_DIR: path.join(repoRoot, ".cache", "pgwt"),
    PGWT_NO_WATCH: "1",
  } satisfies Record<string, string>;

  const run = (cwd: string, args: string[], extraEnv: Record<string, string> = {}) => {
    const { promise, resolve, reject } = Promise.withResolvers<CliRun>();
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...env, ...extraEnv } });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));

    return promise;
  };

  const json = async <T,>(cwd: string, args: string[], extraEnv: Record<string, string> = {}) => {
    const split = args.includes("--") ? args.indexOf("--") : args.length;
    const result = await run(cwd, args.toSpliced(split, 0, "--json"), extraEnv);

    if (result.code !== 0) throw new Error(`pgwt ${args.join(" ")} exited ${result.code}: ${result.stdout}${result.stderr}`);

    // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- SAFETY: tests name the shape pgwt --json prints and assert on its fields
    return JSON.parse(result.stdout) as T;
  };

  const repo = (name: string) => {
    const dir = path.join(root, name);

    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q", "-b", "main"]);
    writeFileSync(path.join(dir, "README.md"), "test\n");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-q", "-m", "init"]);

    return dir;
  };

  const worktree = (repoDir: string, name: string) => {
    const dir = path.join(root, name);

    git(repoDir, ["worktree", "add", "-q", dir]);

    return dir;
  };

  const cleanup = async () => {
    await run(root, ["down", "--all"]);
    rmSync(root, { recursive: true, force: true });
  };

  return { root, env, run, json, repo, worktree, cleanup } satisfies Sandbox;
}

/** Runs `work` with a client connected to `url`, then closes it. */
export async function withSql<T>(url: string, work: (sql: SQL) => Promise<T>) {
  const sql = new SQL(url, { max: 1 });

  try {
    return await work(sql);
  } finally {
    await sql.close({ timeout: 0 });
  }
}

/** The fields of `pgwt up --json` tests read. */
export type UpJson = { id: string; url: string; port: number; state: string; origin: string; clone: string | null; version: string };
