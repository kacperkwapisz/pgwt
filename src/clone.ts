import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

import { PgwtError } from "./errors.ts";
import { cloneTree } from "./native.ts";

/** How a directory was copied: one APFS clone, reflinks (btrfs, XFS, bcachefs), or a plain copy. */
export type CloneMethod = "clonefile" | "reflink" | "copy";

function cp(args: string[]) {
  return spawnSync("cp", args, { encoding: "utf8" });
}

/**
 * Copies the directory `source` to `target` (which must not exist) as cheaply as the filesystem allows. On macOS one
 * `clonefile(2)` call clones the whole tree; on Linux `cp --reflink=always` shares blocks where the filesystem can and
 * a plain `cp -a` copies otherwise.
 */
export function cloneDir(source: string, target: string) {
  if (process.platform === "darwin") {
    if (cloneTree(source, target)) return "clonefile" as const;
    rmSync(target, { recursive: true, force: true });
    const copied = cp(["-pR", source, target]);

    if (copied.status !== 0) throw new PgwtError("copy_failed", `Couldn't copy ${source} to ${target}: ${copied.stderr.trim()}`);

    return "copy" as const;
  }

  if (cp(["-a", "--reflink=always", source, target]).status === 0) return "reflink" as const;
  rmSync(target, { recursive: true, force: true });
  const copied = cp(["-a", source, target]);

  if (copied.status !== 0) throw new PgwtError("copy_failed", `Couldn't copy ${source} to ${target}: ${copied.stderr.trim()}`);

  return "copy" as const;
}
