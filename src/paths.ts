import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Environment variables as pgwt reads them; tests pass their own. */
export type Env = Record<string, string | undefined>;

/** The first `length` hex characters of the SHA-256 of `input`. */
export function shortHash(input: string, length = 8) {
  return createHash("sha256").update(input).digest("hex").slice(0, length);
}

/** A short, filesystem-safe name for a folder: lowercase letters, digits and dashes, at most 20 characters. */
export function slugify(name: string) {
  const slug = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 20)
    .replace(/-+$/u, "");

  return slug || "root";
}

/** The home folder: `$HOME` when set, so a child process with another HOME uses it. */
export function homeDir(env: Env) {
  return env.HOME || os.homedir();
}

/** Where instances and templates live: `$PGWT_DATA_DIR`, else `$XDG_DATA_HOME/pgwt`, else `~/.local/share/pgwt`. */
export function dataRoot(env: Env) {
  if (env.PGWT_DATA_DIR) return path.resolve(env.PGWT_DATA_DIR);

  return path.join(env.XDG_DATA_HOME || path.join(homeDir(env), ".local", "share"), "pgwt");
}

/** Where Postgres binaries are cached: `$PGWT_CACHE_DIR`, else `$XDG_CACHE_HOME/pgwt`, else `~/.cache/pgwt`. */
export function cacheRoot(env: Env) {
  if (env.PGWT_CACHE_DIR) return path.resolve(env.PGWT_CACHE_DIR);

  return path.join(env.XDG_CACHE_HOME || path.join(homeDir(env), ".cache"), "pgwt");
}

/** A worktree: its root, the main checkout of its repository, and the ids pgwt files them under. */
export type Worktree = {
  root: string;
  repoRoot: string;
  id: string;
  repoId: string;
  git: boolean;
};

/** The id of a folder: its slug and a hash of its full path, so two checkouts named `app` never collide. */
export function folderId(folder: string) {
  return `${slugify(path.basename(folder))}-${shortHash(folder)}`;
}

/**
 * The worktree that contains `cwd`: `git rev-parse --show-toplevel` when `cwd` is inside a git repository, else `cwd`
 * itself. Worktrees of one repository share `repoRoot` (the main checkout), so they share templates.
 */
export function findWorktree(cwd: string) {
  const real = realpathSync(cwd);
  const git = spawnSync("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: real, encoding: "utf8" });
  const [top, common] = git.status === 0 ? git.stdout.trim().split("\n") : [];

  if (!top || !common) {
    return { root: real, repoRoot: real, id: folderId(real), repoId: folderId(real), git: false } satisfies Worktree;
  }

  const root = realpathSync(top);
  const commonDir = realpathSync(common);
  const repoRoot = path.basename(commonDir) === ".git" ? path.dirname(commonDir) : commonDir;

  return { root, repoRoot, id: folderId(root), repoId: folderId(repoRoot), git: true } satisfies Worktree;
}

const SOCKET_PATH_LIMIT = process.platform === "darwin" ? 103 : 107;

/**
 * The folder for a server's unix socket: `<dir>/socket`, pgwt's own and only the user's (0700), unless the socket's
 * path would pass the OS limit (104 bytes on macOS), in which case the server listens on TCP only and this is an empty
 * string.
 */
export function socketDirFor(dir: string, port: number) {
  const folder = path.join(dir, "socket");

  return Buffer.byteLength(path.join(folder, `.s.PGSQL.${port}`)) <= SOCKET_PATH_LIMIT ? folder : "";
}
