import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const wanted = readFileSync(path.join(import.meta.dirname, "..", ".bun-version"), "utf8").trim();
const configs = process.argv.length > 2 ? process.argv.slice(2) : ["tsconfig.json"];
const parts = (version: string) => version.split(/[.-]/u).slice(0, 3).map(Number);
const [have, want] = [parts(Bun.version), parts(wanted)];
const differs = have.findIndex((part, index) => part !== want[index]);

// WARNING: a Bun without `bun check` runs the nearest "check" script instead, which at the root is the whole check: refuse it.
if (differs !== -1 && (have[differs] ?? 0) < (want[differs] ?? 0)) {
  console.error(`typecheck needs Bun ${wanted} (.bun-version) for bun check; this is Bun ${Bun.version}. Run \`bun upgrade\`.`);
  process.exit(2);
}

let failed = false;

for (const config of configs) {
  const checked = spawnSync(process.execPath, ["check", "--no-script", "--no-pretty", "--all", "-p", config], { stdio: "inherit" });

  if (checked.status !== 0) failed = true;
}

process.exit(failed ? 1 : 0);
