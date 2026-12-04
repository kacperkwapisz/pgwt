import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// oxlint-disable-next-line import/no-relative-parent-imports -- this maintainer tool prints PINNED_TREES with pgwt's own download and treeHash
import { download, PINNED, PLATFORMS } from "../src/binaries.ts";

const scratch = mkdtempSync(path.join(os.tmpdir(), "pgwt-trees-"));
const env = { PGWT_CACHE_DIR: path.join(scratch, "cache"), PGWT_DATA_DIR: path.join(scratch, "data") };
const lines: string[] = [];

try {
  for (const version of PINNED.keys()) {
    lines.push("  [", `    "${version}",`, "    new Map<Platform, string>([");

    for (const platform of PLATFORMS) {
      const tree = await download({ version, platform, target: path.join(scratch, "cache", version, platform), env, log: (line) => console.error(line), tree: undefined });

      lines.push(`      ["${platform}", "${tree}"],`);
      rmSync(path.join(scratch, "cache", version, platform), { recursive: true, force: true });
    }

    lines.push("    ]),", "  ],");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(lines.join("\n"));
