import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

const root = path.resolve(import.meta.dirname, "..");
const dist = path.join(root, "dist");

const TARGETS = new Map([
  ["darwin-arm64", "bun-darwin-arm64"],
  ["darwin-x64", "bun-darwin-x64-baseline"],
  ["linux-x64", "bun-linux-x64-baseline"],
  ["linux-arm64", "bun-linux-arm64"],
]);

const VERSION = /VERSION = "(?<version>[^"]+)"/u.exec(readFileSync(path.join(root, "src", "version.ts"), "utf8"))?.groups?.version ?? "";
const manifest = z.object({ version: z.string() }).parse(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")));
const tag = process.env.GITHUB_REF_TYPE === "tag" ? (process.env.GITHUB_REF_NAME ?? "") : "";

if (manifest.version !== VERSION) {
  console.error(`package.json says ${manifest.version} and src/version.ts says ${VERSION}; bump both`);
  process.exit(1);
}

if (tag && tag !== `v${VERSION}`) {
  console.error(`The tag is ${tag} but this commit is version ${VERSION}; tag v${VERSION} instead`);
  process.exit(1);
}

const only = process.argv.slice(2);
const platforms = only.length > 0 ? only : [...TARGETS.keys()];

rmSync(dist, { recursive: true, force: true });

mkdirSync(dist, { recursive: true });

const sums: string[] = [];

for (const platform of platforms) {
  const target = TARGETS.get(platform);

  if (!target) {
    console.error(`Unknown platform ${platform}; use ${[...TARGETS.keys()].join(", ")}`);
    process.exit(2);
  }

  const outfile = path.join(dist, `pgwt-${platform}`);
  const built = spawnSync("bun", ["build", path.join(root, "src", "cli.ts"), "--compile", "--minify", `--target=${target}`, "--outfile", outfile], { stdio: "inherit" });

  if (built.status !== 0) process.exit(built.status ?? 1);

  // WARNING: Apple Silicon kills unsigned binaries; Bun signs on macOS, but a binary cross-built elsewhere needs codesign.
  if (platform.startsWith("darwin") && process.platform === "darwin") spawnSync("codesign", ["--force", "--sign", "-", outfile], { stdio: "inherit" });
  sums.push(`${createHash("sha256").update(readFileSync(outfile)).digest("hex")}  pgwt-${platform}`);
}

writeFileSync(path.join(dist, "SHA256SUMS"), `${sums.join("\n")}\n`);

console.log(`Built pgwt ${VERSION} for ${platforms.join(", ")} in dist/`);
