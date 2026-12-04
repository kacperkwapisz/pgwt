import { spawnSync } from "node:child_process";
import path from "node:path";

// WARNING: tests read binaries from this folder (src/cli.test-utils.ts); keep both paths the same.
const cache = path.resolve(import.meta.dirname, "..", ".cache", "pgwt");
const versions = (process.env.PGWT_TEST_VERSIONS ?? "17,18").split(",").filter(Boolean);

for (const version of versions) {
  const run = spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "src", "cli.ts"), "install", version], { stdio: "inherit", env: { ...process.env, PGWT_CACHE_DIR: cache } });

  if (run.status !== 0) process.exit(run.status ?? 1);
}
