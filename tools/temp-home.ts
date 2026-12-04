import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { withoutGitRepository } from "./git-env.ts";

const [command, ...args] = process.argv.slice(2);

if (!command) {
  console.error("usage: bun tools/temp-home.ts <command> [args…]");
  process.exit(2);
}

// WARNING: test-home-guard.ts accepts only folders made here: keep the prefix in both files the same.
const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "test-home-"));

try {
  const run = spawnSync(command, args, { stdio: "inherit", env: { ...withoutGitRepository(process.env), HOME: home } });

  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
