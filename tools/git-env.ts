/**
 * What git sets to point a hook at its repository (`git rev-parse --local-env-vars`). Git passes `GIT_DIR` to hooks
 * (in a worktree, `.git/worktrees/<name>`), so a test that runs `git init` or `git config` in a temporary folder
 * changes the real repository instead.
 */
export const GIT_REPOSITORY_VARIABLES = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
]);

/** The environment without `GIT_REPOSITORY_VARIABLES`. */
export function withoutGitRepository(env: NodeJS.ProcessEnv) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !GIT_REPOSITORY_VARIABLES.has(name)));
}
