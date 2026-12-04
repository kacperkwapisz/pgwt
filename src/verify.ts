import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { PgwtError } from "./errors.ts";
import { dataRoot, type Env } from "./paths.ts";

const OWN_FILES = /^\.pgwt-/u;

function entries(root: string) {
  const found: string[] = [];

  const walk = (relative: string) => {
    const names = readdirSync(path.join(root, relative)).toSorted().filter((name) => relative !== "" || !OWN_FILES.test(name));

    for (const name of names) {
      const entry = path.posix.join(relative, name);

      found.push(entry);

      if (lstatSync(path.join(root, entry)).isDirectory()) walk(entry);
    }
  };

  walk("");

  return found;
}

/**
 * The SHA-256 of an unpacked Postgres build: every folder, link (with its target) and file (with its owner-execute bit
 * and its own SHA-256) below `root`, in name order, leaving out pgwt's own `.pgwt-*` files at the top.
 */
export function treeHash(root: string) {
  const lines = entries(root).map((entry) => {
    const file = path.join(root, entry);
    const stat = lstatSync(file);

    if (stat.isSymbolicLink()) return `l ${entry} ${readlinkSync(file)}`;

    if (stat.isDirectory()) return `d ${entry}`;

    if (!stat.isFile()) return `? ${entry}`;

    return `f ${entry} ${Math.floor(stat.mode / 0o100) % 2 === 1 ? "x" : "-"} ${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
  });

  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * What every entry below `root` is on disk right now, hashed: name, inode, size, mode, and the modification and
 * change times in nanoseconds. Writing, replacing, adding or removing any file changes it, and nobody but the kernel
 * sets a change time, so a fingerprint that still matches means nothing changed since the tree was hashed. Takes a few
 * milliseconds where `treeHash` reads every byte.
 */
export function fingerprint(root: string) {
  const lines = entries(root).map((entry) => {
    const stat = lstatSync(path.join(root, entry), { bigint: true });

    return `${entry} ${stat.dev} ${stat.ino} ${stat.size} ${stat.mode} ${stat.mtimeNs} ${stat.ctimeNs}`;
  });

  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

const Stamp = z.object({ tree: z.string(), fingerprint: z.string() });

/** Where pgwt notes the builds it verified: in the data folder, which is this user's, never the shared cache. */
export function stampFile(env: Env, build: string) {
  return path.join(dataRoot(env), "verified", `${build}.json`);
}

/** Where pgwt keeps the tree of an unpinned build it unpacked itself: in the data folder, out of the cache's reach. */
export function treeRecord(env: Env, build: string) {
  return path.join(dataRoot(env), "verified", `${build}.tree`);
}

function readStamp(file: string) {
  try {
    return Stamp.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** Notes that a build matched `tree` while its files had `print` (`fingerprint`); a stamp that can't be written only costs the next start a full hash. */
export function writeStamp(env: Env, build: string, stamp: z.input<typeof Stamp>) {
  const file = stampFile(env, build);

  try {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.${process.pid}`, JSON.stringify(stamp));
    renameSync(`${file}.${process.pid}`, file);
  } catch {
    return false;
  }

  return true;
}

/**
 * Checks that the build at `root` is still the one `tree` names before pgwt runs it. When the stamp in the data
 * folder says this exact tree (same files, inodes, sizes and times) matched before, that's enough; otherwise every
 * file is hashed again. A build that doesn't match, or that changes while it's hashed, is refused, so a cache someone
 * else could write can't swap in a changed `postgres` or library.
 */
export function verifyBuild(options: { root: string; build: string; tree: string; env: Env; label: string }) {
  const { root, build, tree, env, label } = options;
  const stamp = readStamp(stampFile(env, build));
  const before = fingerprint(root);

  if (stamp?.tree === tree && stamp.fingerprint === before) return "stamp";
  const actual = treeHash(root);

  if (actual !== tree) throw new PgwtError("checksum_mismatch", `The cached ${label} in ${root} changed since it was installed (its files hash to ${actual}, not ${tree}); pgwt won't run it. Delete that folder and run pgwt install again`);

  if (fingerprint(root) !== before) throw new PgwtError("checksum_mismatch", `The cached ${label} in ${root} changed while pgwt was checking it; pgwt won't run it. Run the command again, and find out what writes that folder`);
  writeStamp(env, build, { tree, fingerprint: before });

  return "hashed";
}
