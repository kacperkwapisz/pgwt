import { loadConfig, type Config } from "./config.ts";
import { findWorktree, type Env, type Worktree } from "./paths.ts";

/** What every command works with: the environment, the worktree, its config, and where notes go (stderr). */
export type Context = {
  env: Env;
  worktree: Worktree;
  config: Config;
  log: (line: string) => void;
};

/** The context for the worktree containing `cwd`. */
export function createContext(cwd: string, env: Env, log: (line: string) => void) {
  const worktree = findWorktree(cwd);

  return { env, worktree, config: loadConfig(worktree.root, env), log } satisfies Context;
}

/** True when pgwt runs in CI (`CI=true`, as GitHub Actions and most CI services set). */
export function inCi(env: Env) {
  return env.CI === "true" || env.CI === "1";
}
