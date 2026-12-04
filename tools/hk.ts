import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const VERSION = "2.13.0";

const RELEASES = new Map([
  ["darwin-arm64", { asset: "hk-aarch64-apple-darwin.tar.gz", sha256: "64efc441dc0858a175909fd6253ddd6c540da80e7d1bd2a2ad0ec9c0cdab3d97" }],
  ["linux-arm64", { asset: "hk-aarch64-unknown-linux-gnu.tar.gz", sha256: "490196a4e638991c671f42941d72ade4d00b14750145f34fc64377b49fc070bb" }],
  ["linux-x64", { asset: "hk-x86_64-unknown-linux-gnu.tar.gz", sha256: "8ff0b29c9925d73df9b14af7fc43ace86de03db73eafa3046750fce5c39e1955" }],
]);

const root = path.resolve(import.meta.dirname, "..");
const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: root, encoding: "utf8" });

if (process.env.CI || run("git", ["rev-parse", "--git-dir"]).status !== 0) process.exit(0);

// WARNING: the hooks live in the git config every worktree shares, so hk must sit in the main checkout: a worktree's node_modules goes away with the worktree and leaves every commit failing with "hk: command not found".
const common = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout.trim();
const checkout = common ? path.dirname(common) : root;
const folder = path.join(checkout, "node_modules", ".cache", "hk", VERSION);
const bundled = path.join(folder, "hk");

function onPath() {
  const found = run("hk", ["--version"]);

  return found.status === 0 && found.stdout.includes(VERSION) ? "hk" : null;
}

async function download() {
  const release = RELEASES.get(`${process.platform}-${process.arch}`);

  if (!release) {
    console.warn(`No hk ${VERSION} download for ${process.platform}-${process.arch}; install hk (brew install hk) and run hk install for the git hooks`);

    return null;
  }

  const response = await fetch(`https://github.com/jdx/hk/releases/download/v${VERSION}/${release.asset}`);

  if (!response.ok) throw new Error(`Couldn't download hk ${VERSION}: GitHub answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sum = createHash("sha256").update(bytes).digest("hex");

  if (sum !== release.sha256) throw new Error(`hk ${VERSION}'s download doesn't match its checksum (${sum})`);
  const archive = path.join(os.tmpdir(), `${release.asset}-${process.pid}`);
  fs.writeFileSync(archive, bytes);
  fs.mkdirSync(folder, { recursive: true });
  const unpacked = run("tar", ["-xzf", archive, "-C", folder]);
  fs.rmSync(archive, { force: true });

  if (unpacked.status !== 0) throw new Error(`Couldn't unpack hk: ${unpacked.stderr}`);

  return bundled;
}

async function downloadOrWarn() {
  try {
    return await download();
  } catch (cause) {
    console.warn(`No git hooks: ${cause instanceof Error ? cause.message : String(cause)}. Run bun tools/hk.ts again, or install hk ${VERSION} and run hk install`);

    return null;
  }
}

const hk = onPath() ?? (fs.existsSync(bundled) ? bundled : await downloadOrWarn());

if (!hk) process.exit(0);

const installed = run(hk, ["install"]);

if (installed.status !== 0) {
  console.warn(`hk install failed: ${installed.stderr.trim()}`);
  process.exit(0);
}

console.log(`Git hooks installed with hk ${VERSION} (hk.pkl)`);
